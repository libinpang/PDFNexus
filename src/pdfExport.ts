import { App, TFile, normalizePath } from "obsidian";
import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFString,
} from "pdf-lib";
import { COLOR_MAP } from "./constants";
import { sanitizeFileName } from "./noteSync";
import type { NormalizedRect, PdfAnnotation } from "./types";

const PDFNEXUS_NM_PREFIX = "pdfnexus:";

export interface ExportPdfOptions {
	includeHighlights?: boolean;
	includeUnderlines?: boolean;
	includeAreas?: boolean;
	includeComments?: boolean;
	preserveFingerprint?: string;
}

export interface ExportPdfBytesResult {
	bytes: Uint8Array;
	exportedCount: number;
	skippedCount: number;
}

export interface ExportPdfFileOptions extends ExportPdfOptions {
	mode: "copy" | "overwrite";
	copyBaseName?: string;
}

export interface ExportPdfFileResult {
	file: TFile;
	exportedCount: number;
	skippedCount: number;
}

interface PdfBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PdfPoint {
	x: number;
	y: number;
}

function hexToRgbUnit(hex: string): [number, number, number] {
	const cleaned = hex.replace(/^#/, "");
	if (cleaned.length !== 6) return [1, 0.85, 0.1];
	const r = Number.parseInt(cleaned.slice(0, 2), 16) / 255;
	const g = Number.parseInt(cleaned.slice(2, 4), 16) / 255;
	const b = Number.parseInt(cleaned.slice(4, 6), 16) / 255;
	return [
		Number.isFinite(r) ? r : 1,
		Number.isFinite(g) ? g : 0.85,
		Number.isFinite(b) ? b : 0.1,
	];
}

function formatPdfDate(timestampMs: number): string {
	const d = new Date(timestampMs || Date.now());
	const pad = (n: number) => String(n).padStart(2, "0");
	return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(
		d.getUTCHours(),
	)}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/**
 * Maps a normalized viewport point (u: 0..1 left->right, v: 0..1 top->bottom)
 * into unrotated PDF user-space coordinates respecting CropBox and page rotation.
 */
export function viewportNormToPdfPoint(
	u: number,
	v: number,
	box: PdfBox,
	rotationDegrees: number,
): PdfPoint {
	const rot = ((rotationDegrees % 360) + 360) % 360;
	switch (rot) {
		case 90:
			return {
				x: box.x + v * box.width,
				y: box.y + u * box.height,
			};
		case 180:
			return {
				x: box.x + (1 - u) * box.width,
				y: box.y + v * box.height,
			};
		case 270:
			return {
				x: box.x + (1 - v) * box.width,
				y: box.y + (1 - u) * box.height,
			};
		case 0:
		default:
			return {
				x: box.x + u * box.width,
				y: box.y + (1 - v) * box.height,
			};
	}
}

function rectToQuadAndBounds(
	rects: NormalizedRect[],
	box: PdfBox,
	rotationDegrees: number,
): { quadPoints: number[]; bounds: [number, number, number, number] } {
	const quadPoints: number[] = [];
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	const track = (pt: PdfPoint) => {
		if (pt.x < minX) minX = pt.x;
		if (pt.y < minY) minY = pt.y;
		if (pt.x > maxX) maxX = pt.x;
		if (pt.y > maxY) maxY = pt.y;
	};

	for (const r of rects) {
		const x1 = Math.max(0, Math.min(1, r.x));
		const y1 = Math.max(0, Math.min(1, r.y));
		const x2 = Math.max(0, Math.min(1, r.x + r.w));
		const y2 = Math.max(0, Math.min(1, r.y + r.h));

		// Standard Acrobat/Preview/PDF.js QuadPoints order: TL, TR, BL, BR
		const tl = viewportNormToPdfPoint(x1, y1, box, rotationDegrees);
		const tr = viewportNormToPdfPoint(x2, y1, box, rotationDegrees);
		const bl = viewportNormToPdfPoint(x1, y2, box, rotationDegrees);
		const br = viewportNormToPdfPoint(x2, y2, box, rotationDegrees);

		track(tl);
		track(tr);
		track(bl);
		track(br);

		quadPoints.push(tl.x, tl.y, tr.x, tr.y, bl.x, bl.y, br.x, br.y);
	}

	return {
		quadPoints,
		bounds: [minX, minY, maxX, maxY],
	};
}

function randomHex32(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

function stripExistingPdfNexusAnnots(pdfDoc: PDFDocument, annotsArray: PDFArray): void {
	for (let i = annotsArray.size() - 1; i >= 0; i--) {
		const rawEntry = annotsArray.get(i);
		const dict = pdfDoc.context.lookupMaybe(rawEntry, PDFDict);
		if (!dict) continue;
		const nmObj = dict.lookupMaybe(PDFName.of("NM"), PDFString, PDFHexString);
		if (!nmObj) continue;
		try {
			const nmText = nmObj.decodeText();
			if (nmText.startsWith(PDFNEXUS_NM_PREFIX)) {
				annotsArray.remove(i);
			}
		} catch {
			// Ignore malformed /NM strings
		}
	}
}

export async function exportAnnotationsToPdfBytes(
	pdfBytes: ArrayBuffer | Uint8Array,
	annotations: PdfAnnotation[],
	options: ExportPdfOptions = {},
): Promise<ExportPdfBytesResult> {
	const includeHighlights = options.includeHighlights ?? true;
	const includeUnderlines = options.includeUnderlines ?? true;
	const includeAreas = options.includeAreas ?? true;
	const includeComments = options.includeComments ?? true;

	const pdfDoc = await PDFDocument.load(pdfBytes);
	const pageCount = pdfDoc.getPageCount();

	const byPage = new Map<number, PdfAnnotation[]>();
	let skippedCount = 0;

	for (const ann of annotations) {
		if (
			(ann.kind === "highlight" && !includeHighlights) ||
			(ann.kind === "underline" && !includeUnderlines) ||
			(ann.kind === "area" && !includeAreas)
		) {
			continue;
		}
		if (ann.page < 1 || ann.page > pageCount || ann.rects.length === 0) {
			skippedCount += 1;
			continue;
		}
		const list = byPage.get(ann.page) ?? [];
		list.push(ann);
		byPage.set(ann.page, list);
	}

	let exportedCount = 0;

	for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
		const page = pdfDoc.getPage(pageNum - 1);
		const pageAnns = byPage.get(pageNum) ?? [];

		let annotsArray = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		if (annotsArray) {
			stripExistingPdfNexusAnnots(pdfDoc, annotsArray);
		} else if (pageAnns.length > 0) {
			annotsArray = pdfDoc.context.obj([]);
			page.node.set(PDFName.of("Annots"), annotsArray);
		}

		if (!annotsArray || pageAnns.length === 0) continue;

		const box = page.getCropBox();
		const rotation = page.getRotation().angle;

		for (const ann of pageAnns) {
			const { quadPoints, bounds } = rectToQuadAndBounds(ann.rects, box, rotation);
			if (!bounds.every((n) => Number.isFinite(n))) {
				skippedCount += 1;
				continue;
			}

			const colorInfo = COLOR_MAP[ann.color] ?? COLOR_MAP.yellow;
			const rgb = hexToRgbUnit(colorInfo.hex);

			const baseFields = {
				Type: PDFName.of("Annot"),
				Rect: bounds,
				C: rgb,
				F: 4, // Print flag
				NM: PDFHexString.fromText(`${PDFNEXUS_NM_PREFIX}${ann.id}`),
				T: PDFHexString.fromText("PDFNexus"),
				M: PDFString.of(formatPdfDate(ann.updatedAt || ann.createdAt)),
				CreationDate: PDFString.of(formatPdfDate(ann.createdAt)),
				P: page.ref,
			};

			let annotDict: PDFDict;
			if (ann.kind === "highlight") {
				annotDict = pdfDoc.context.obj({
					...baseFields,
					Subtype: PDFName.of("Highlight"),
					QuadPoints: quadPoints,
					CA: 0.4,
					...(includeComments && ann.comment
						? { Contents: PDFHexString.fromText(ann.comment) }
						: {}),
				});
			} else if (ann.kind === "underline") {
				annotDict = pdfDoc.context.obj({
					...baseFields,
					Subtype: PDFName.of("Underline"),
					QuadPoints: quadPoints,
					CA: 1,
					...(includeComments && ann.comment
						? { Contents: PDFHexString.fromText(ann.comment) }
						: {}),
				});
			} else {
				const areaNote =
					includeComments && ann.comment ? ann.comment : "PDFNexus image excerpt";
				annotDict = pdfDoc.context.obj({
					...baseFields,
					Subtype: PDFName.of("Square"),
					BS: pdfDoc.context.obj({
						W: 1.5,
						S: PDFName.of("S"),
					}),
					CA: 0.9,
					Contents: PDFHexString.fromText(areaNote),
				});
			}

			const annotRef = pdfDoc.context.register(annotDict);
			annotsArray.push(annotRef);
			exportedCount += 1;
		}
	}

	// Preserve PDF.js document fingerprint across writes by ensuring /ID[0] stays stable
	const fp = options.preserveFingerprint?.trim();
	if (
		!pdfDoc.context.trailerInfo.ID &&
		fp &&
		/^[0-9a-fA-F]{16,}$/.test(fp) &&
		fp.length % 2 === 0
	) {
		pdfDoc.context.trailerInfo.ID = pdfDoc.context.obj([
			PDFHexString.of(fp),
			PDFHexString.of(randomHex32()),
		]);
	}

	const bytes = await pdfDoc.save();
	return { bytes, exportedCount, skippedCount };
}

export async function exportAnnotationsToVaultPdf(
	app: App,
	pdfFile: TFile,
	annotations: PdfAnnotation[],
	options: ExportPdfFileOptions,
): Promise<ExportPdfFileResult> {
	const sourceBytes = await app.vault.readBinary(pdfFile);
	const { bytes, exportedCount, skippedCount } = await exportAnnotationsToPdfBytes(
		sourceBytes,
		annotations,
		options,
	);

	const outputBuffer = bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer;

	if (options.mode === "overwrite") {
		await app.vault.modifyBinary(pdfFile, outputBuffer);
		return { file: pdfFile, exportedCount, skippedCount };
	}

	const parentPath =
		pdfFile.parent && pdfFile.parent.path !== "/" ? pdfFile.parent.path : "";
	const rawName = (options.copyBaseName ?? `${pdfFile.basename} (annotated)`).replace(
		/\.pdf$/i,
		"",
	);
	const safeBase = sanitizeFileName(rawName) || `${pdfFile.basename} (annotated)`;

	let candidatePath = normalizePath(
		parentPath ? `${parentPath}/${safeBase}.pdf` : `${safeBase}.pdf`,
	);
	let counter = 2;
	while (app.vault.getAbstractFileByPath(candidatePath)) {
		candidatePath = normalizePath(
			parentPath
				? `${parentPath}/${safeBase} ${counter}.pdf`
				: `${safeBase} ${counter}.pdf`,
		);
		counter += 1;
	}

	const created = await app.vault.createBinary(candidatePath, outputBuffer);
	return { file: created, exportedCount, skippedCount };
}
