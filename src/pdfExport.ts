import { App, TFile, normalizePath } from "obsidian";
import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFRef,
	PDFString,
} from "pdf-lib";
import { COLOR_MAP, HIGHLIGHT_COLORS } from "./constants";
import { sanitizeFileName } from "./noteSync";
import type {
	AnnotationKind,
	HighlightColorKey,
	NormalizedRect,
	PdfAnnotation,
} from "./types";

const PDFNEXUS_NM_PREFIX = "pdfnexus:";
const DEFAULT_AREA_NOTE = "PDFNexus image excerpt";

export interface ExportPdfOptions {
	includeHighlights?: boolean;
	includeUnderlines?: boolean;
	includeAreas?: boolean;
	includeComments?: boolean;
	preserveFingerprint?: string;
	regenerateFingerprint?: boolean;
}

export interface EmbeddedPdfNexusAnnotation {
	id: string;
	page: number;
	kind: AnnotationKind;
	color: HighlightColorKey;
	comment: string;
	rects: NormalizedRect[];
	createdAt: number;
	updatedAt: number;
}

export interface InspectEmbeddedPdfResult {
	embeddedAnnotations: EmbeddedPdfNexusAnnotation[];
	/**
	 * In-memory PDF bytes with PDFNexus-managed annotations stripped so PDF.js
	 * does not draw duplicate highlights/underlines beneath PDFNexus overlays.
	 * Null when no PDFNexus annotations exist or when stripping is skipped.
	 */
	strippedBytes: Uint8Array | null;
}

export interface EmbeddedPdfMutationResult {
	affectedCount: number;
	modified: boolean;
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

/**
 * Inverse of viewportNormToPdfPoint: maps an unrotated PDF user-space point
 * back into normalized viewport coordinates (u: 0..1 left->right, v: 0..1 top->bottom).
 */
export function pdfPointToViewportNorm(
	x: number,
	y: number,
	box: PdfBox,
	rotationDegrees: number,
): { u: number; v: number } {
	const w = box.width || 1;
	const h = box.height || 1;
	const nx = (x - box.x) / w;
	const ny = (y - box.y) / h;
	const rot = ((rotationDegrees % 360) + 360) % 360;
	switch (rot) {
		case 90:
			return { u: ny, v: nx };
		case 180:
			return { u: 1 - nx, v: ny };
		case 270:
			return { u: 1 - ny, v: 1 - nx };
		case 0:
		default:
			return { u: nx, v: 1 - ny };
	}
}

function clamp01(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(1, value));
}

function parsePdfDate(raw: string | undefined): number {
	if (!raw) return Date.now();
	const match = raw.match(
		/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+-]\d{2}'?\d{2}'?)?/,
	);
	if (!match) return Date.now();
	const year = Number.parseInt(match[1] ?? "1970", 10);
	const month = Number.parseInt(match[2] ?? "1", 10) - 1;
	const day = Number.parseInt(match[3] ?? "1", 10);
	const hour = Number.parseInt(match[4] ?? "0", 10);
	const min = Number.parseInt(match[5] ?? "0", 10);
	const sec = Number.parseInt(match[6] ?? "0", 10);
	let utcMs = Date.UTC(year, month, day, hour, min, sec);
	const tz = match[7];
	if (tz && tz !== "Z") {
		const tzMatch = tz.match(/^([+-])(\d{2})'?(\d{2})'?$/);
		if (tzMatch) {
			const sign = tzMatch[1] === "+" ? 1 : -1;
			const offsetMins =
				Number.parseInt(tzMatch[2] ?? "0", 10) * 60 +
				Number.parseInt(tzMatch[3] ?? "0", 10);
			utcMs -= sign * offsetMins * 60 * 1000;
		}
	}
	return Number.isFinite(utcMs) ? utcMs : Date.now();
}

function rgbToClosestColorKey(rgb: [number, number, number] | null): HighlightColorKey {
	if (!rgb) return "yellow";
	let bestKey: HighlightColorKey = "yellow";
	let bestDist = Number.POSITIVE_INFINITY;
	for (const opt of HIGHLIGHT_COLORS) {
		const [r, g, b] = hexToRgbUnit(opt.hex);
		const dr = rgb[0] - r;
		const dg = rgb[1] - g;
		const db = rgb[2] - b;
		const dist = dr * dr + dg * dg + db * db;
		if (dist < bestDist) {
			bestDist = dist;
			bestKey = opt.key;
		}
	}
	return bestKey;
}

function readPdfNumberArray(arr: PDFArray | undefined): number[] {
	if (!arr) return [];
	const values: number[] = [];
	for (let i = 0; i < arr.size(); i++) {
		const num = arr.lookupMaybe(i, PDFNumber);
		if (!num) return [];
		const val = num.asNumber();
		if (!Number.isFinite(val)) return [];
		values.push(val);
	}
	return values;
}

function extractAnnotNormalizedRects(
	dict: PDFDict,
	box: PdfBox,
	rotationDegrees: number,
): NormalizedRect[] {
	const rects: NormalizedRect[] = [];
	const qpArr = dict.lookupMaybe(PDFName.of("QuadPoints"), PDFArray);
	const qp = readPdfNumberArray(qpArr);
	if (qp.length >= 8 && qp.length % 8 === 0) {
		for (let i = 0; i < qp.length; i += 8) {
			const pts = [
				pdfPointToViewportNorm(qp[i]!, qp[i + 1]!, box, rotationDegrees),
				pdfPointToViewportNorm(qp[i + 2]!, qp[i + 3]!, box, rotationDegrees),
				pdfPointToViewportNorm(qp[i + 4]!, qp[i + 5]!, box, rotationDegrees),
				pdfPointToViewportNorm(qp[i + 6]!, qp[i + 7]!, box, rotationDegrees),
			];
			const minU = clamp01(Math.min(pts[0]!.u, pts[1]!.u, pts[2]!.u, pts[3]!.u));
			const maxU = clamp01(Math.max(pts[0]!.u, pts[1]!.u, pts[2]!.u, pts[3]!.u));
			const minV = clamp01(Math.min(pts[0]!.v, pts[1]!.v, pts[2]!.v, pts[3]!.v));
			const maxV = clamp01(Math.max(pts[0]!.v, pts[1]!.v, pts[2]!.v, pts[3]!.v));
			const w = maxU - minU;
			const h = maxV - minV;
			if (w > 0.0005 && h > 0.0005) {
				rects.push({ x: minU, y: minV, w, h });
			}
		}
		if (rects.length > 0) return rects;
	}

	const rectArr = dict.lookupMaybe(PDFName.of("Rect"), PDFArray);
	const r = readPdfNumberArray(rectArr);
	if (r.length === 4) {
		const p1 = pdfPointToViewportNorm(r[0]!, r[1]!, box, rotationDegrees);
		const p2 = pdfPointToViewportNorm(r[2]!, r[3]!, box, rotationDegrees);
		const minU = clamp01(Math.min(p1.u, p2.u));
		const maxU = clamp01(Math.max(p1.u, p2.u));
		const minV = clamp01(Math.min(p1.v, p2.v));
		const maxV = clamp01(Math.max(p1.v, p2.v));
		const w = maxU - minU;
		const h = maxV - minV;
		if (w > 0.0005 && h > 0.0005) {
			rects.push({ x: minU, y: minV, w, h });
		}
	}

	return rects;
}

function readPdfNexusIdFromAnnot(dict: PDFDict): string | null {
	const nmObj = dict.lookupMaybe(PDFName.of("NM"), PDFString, PDFHexString);
	if (!nmObj) return null;
	try {
		const nmText = nmObj.decodeText();
		if (!nmText.startsWith(PDFNEXUS_NM_PREFIX)) return null;
		const id = nmText.slice(PDFNEXUS_NM_PREFIX.length).trim();
		return id || null;
	} catch {
		return null;
	}
}

function parseEmbeddedPdfNexusAnnot(
	dict: PDFDict,
	pageNumber: number,
	box: PdfBox,
	rotationDegrees: number,
): EmbeddedPdfNexusAnnotation | null {
	const id = readPdfNexusIdFromAnnot(dict);
	if (!id) return null;

	const subtypeObj = dict.lookupMaybe(PDFName.of("Subtype"), PDFName);
	const subtype = subtypeObj?.decodeText();
	let kind: AnnotationKind;
	if (subtype === "Highlight") {
		kind = "highlight";
	} else if (subtype === "Underline") {
		kind = "underline";
	} else if (subtype === "Square") {
		kind = "area";
	} else {
		return null;
	}

	const rects = extractAnnotNormalizedRects(dict, box, rotationDegrees);
	if (rects.length === 0) return null;

	const colorNums = readPdfNumberArray(dict.lookupMaybe(PDFName.of("C"), PDFArray));
	const color = rgbToClosestColorKey(
		colorNums.length >= 3 ? [colorNums[0]!, colorNums[1]!, colorNums[2]!] : null,
	);

	let comment = "";
	const contentsObj = dict.lookupMaybe(PDFName.of("Contents"), PDFString, PDFHexString);
	if (contentsObj) {
		try {
			const decoded = contentsObj.decodeText().trim();
			if (!(kind === "area" && decoded === DEFAULT_AREA_NOTE)) {
				comment = decoded;
			}
		} catch {
			// Ignore malformed /Contents strings
		}
	}

	const createdRaw = dict
		.lookupMaybe(PDFName.of("CreationDate"), PDFString, PDFHexString)
		?.decodeText();
	const updatedRaw = dict
		.lookupMaybe(PDFName.of("M"), PDFString, PDFHexString)
		?.decodeText();
	const createdAt = parsePdfDate(createdRaw);
	const updatedAt = updatedRaw ? parsePdfDate(updatedRaw) : createdAt;

	return {
		id,
		page: pageNumber,
		kind,
		color,
		comment,
		rects,
		createdAt,
		updatedAt,
	};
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

function ensureTrailerFingerprint(
	pdfDoc: PDFDocument,
	options: { preserveFingerprint?: string; regenerateFingerprint?: boolean },
): void {
	if (options.regenerateFingerprint) {
		pdfDoc.context.trailerInfo.ID = pdfDoc.context.obj([
			PDFHexString.of(randomHex32()),
			PDFHexString.of(randomHex32()),
		]);
		return;
	}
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
}

/**
 * Removes matching PDFNexus annotations (and any linked /Popup annotations)
 * from a page's /Annots array. When targetIds is omitted, removes all pdfnexus:* annotations.
 */
function stripPdfNexusAnnotsFromArray(
	pdfDoc: PDFDocument,
	annotsArray: PDFArray,
	targetIds?: Set<string>,
): number {
	const removedIndices = new Set<number>();
	const removedRefs = new Set<PDFRef>();
	const linkedPopupRefs = new Set<PDFRef>();

	for (let i = 0; i < annotsArray.size(); i++) {
		const rawEntry = annotsArray.get(i);
		const dict = pdfDoc.context.lookupMaybe(rawEntry, PDFDict);
		if (!dict) continue;
		const id = readPdfNexusIdFromAnnot(dict);
		if (!id) continue;
		if (targetIds && !targetIds.has(id)) continue;

		removedIndices.add(i);
		if (rawEntry instanceof PDFRef) {
			removedRefs.add(rawEntry);
		}
		const popupRef = dict.get(PDFName.of("Popup"));
		if (popupRef instanceof PDFRef) {
			linkedPopupRefs.add(popupRef);
		}
	}

	if (removedIndices.size === 0) return 0;

	// Also remove any /Popup annotations linked to the removed PDFNexus annotations.
	if (removedRefs.size > 0 || linkedPopupRefs.size > 0) {
		for (let i = 0; i < annotsArray.size(); i++) {
			if (removedIndices.has(i)) continue;
			const rawEntry = annotsArray.get(i);
			if (rawEntry instanceof PDFRef && linkedPopupRefs.has(rawEntry)) {
				removedIndices.add(i);
				continue;
			}
			const dict = pdfDoc.context.lookupMaybe(rawEntry, PDFDict);
			if (!dict) continue;
			const subtype = dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText();
			if (subtype !== "Popup") continue;
			const parentRef = dict.get(PDFName.of("Parent"));
			if (parentRef instanceof PDFRef && removedRefs.has(parentRef)) {
				removedIndices.add(i);
			}
		}
	}

	for (let i = annotsArray.size() - 1; i >= 0; i--) {
		if (removedIndices.has(i)) {
			annotsArray.remove(i);
		}
	}

	return removedIndices.size;
}

/**
 * Scans a PDF for embedded PDFNexus annotations (tagged with /NM "pdfnexus:<id>")
 * and, when present on a non-encrypted PDF with a stable trailer /ID, returns an
 * in-memory copy with those annotations stripped so PDF.js will not render duplicate
 * underlines/highlights underneath PDFNexus's interactive overlays.
 */
export async function inspectAndStripEmbeddedPdfNexusAnnotations(
	pdfBytes: ArrayBuffer | Uint8Array,
): Promise<InspectEmbeddedPdfResult> {
	try {
		const pdfDoc = await PDFDocument.load(pdfBytes, {
			ignoreEncryption: true,
			updateMetadata: false,
		});
		const pageCount = pdfDoc.getPageCount();
		const embeddedAnnotations: EmbeddedPdfNexusAnnotation[] = [];

		for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
			const page = pdfDoc.getPage(pageNum - 1);
			const annotsArray = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
			if (!annotsArray || annotsArray.size() === 0) continue;

			const box = page.getCropBox();
			const rotation = page.getRotation().angle;

			for (let i = 0; i < annotsArray.size(); i++) {
				const rawEntry = annotsArray.get(i);
				const dict = pdfDoc.context.lookupMaybe(rawEntry, PDFDict);
				if (!dict) continue;
				const parsed = parseEmbeddedPdfNexusAnnot(dict, pageNum, box, rotation);
				if (parsed) {
					embeddedAnnotations.push(parsed);
				}
			}
		}

		if (embeddedAnnotations.length === 0) {
			return { embeddedAnnotations: [], strippedBytes: null };
		}

		// Only produce an in-memory stripped copy when the PDF is not encrypted and
		// carries a trailer /ID so PDF.js's fingerprint stays byte-for-byte identical.
		if (pdfDoc.isEncrypted || !pdfDoc.context.trailerInfo.ID) {
			return { embeddedAnnotations, strippedBytes: null };
		}

		for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
			const page = pdfDoc.getPage(pageNum - 1);
			const annotsArray = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
			if (!annotsArray) continue;
			stripPdfNexusAnnotsFromArray(pdfDoc, annotsArray);
			if (annotsArray.size() === 0) {
				page.node.delete(PDFName.of("Annots"));
			}
		}

		const strippedBytes = await pdfDoc.save();
		return { embeddedAnnotations, strippedBytes };
	} catch {
		return { embeddedAnnotations: [], strippedBytes: null };
	}
}

export async function removeEmbeddedPdfNexusAnnotationsBytes(
	pdfBytes: ArrayBuffer | Uint8Array,
	annotationIds: string[],
	preserveFingerprint?: string,
): Promise<{ bytes: Uint8Array | null; removedCount: number }> {
	const idSet = new Set(annotationIds.filter(Boolean));
	if (idSet.size === 0) return { bytes: null, removedCount: 0 };

	const pdfDoc = await PDFDocument.load(pdfBytes);
	const pageCount = pdfDoc.getPageCount();
	let removedCount = 0;

	for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
		const page = pdfDoc.getPage(pageNum - 1);
		const annotsArray = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		if (!annotsArray) continue;
		const removed = stripPdfNexusAnnotsFromArray(pdfDoc, annotsArray, idSet);
		if (removed > 0) {
			removedCount += removed;
			if (annotsArray.size() === 0) {
				page.node.delete(PDFName.of("Annots"));
			}
		}
	}

	if (removedCount === 0) return { bytes: null, removedCount: 0 };

	ensureTrailerFingerprint(pdfDoc, { preserveFingerprint });
	const bytes = await pdfDoc.save();
	return { bytes, removedCount };
}

export async function removeEmbeddedPdfNexusAnnotations(
	app: App,
	pdfFile: TFile,
	annotationIds: string[],
	preserveFingerprint?: string,
): Promise<EmbeddedPdfMutationResult> {
	const sourceBytes = await app.vault.readBinary(pdfFile);
	const { bytes, removedCount } = await removeEmbeddedPdfNexusAnnotationsBytes(
		sourceBytes,
		annotationIds,
		preserveFingerprint,
	);
	if (!bytes || removedCount === 0) {
		return { affectedCount: 0, modified: false };
	}

	const outputBuffer = bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer;
	await app.vault.modifyBinary(pdfFile, outputBuffer);
	return { affectedCount: removedCount, modified: true };
}

export async function updateEmbeddedPdfNexusAnnotationsBytes(
	pdfBytes: ArrayBuffer | Uint8Array,
	annotations: PdfAnnotation[],
	preserveFingerprint?: string,
): Promise<{ bytes: Uint8Array | null; updatedCount: number }> {
	if (annotations.length === 0) return { bytes: null, updatedCount: 0 };
	const byId = new Map(annotations.map((ann) => [ann.id, ann]));

	const pdfDoc = await PDFDocument.load(pdfBytes);
	const pageCount = pdfDoc.getPageCount();
	let updatedCount = 0;

	for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
		const page = pdfDoc.getPage(pageNum - 1);
		const annotsArray = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		if (!annotsArray) continue;

		for (let i = 0; i < annotsArray.size(); i++) {
			const rawEntry = annotsArray.get(i);
			const dict = pdfDoc.context.lookupMaybe(rawEntry, PDFDict);
			if (!dict) continue;
			const id = readPdfNexusIdFromAnnot(dict);
			if (!id) continue;
			const ann = byId.get(id);
			if (!ann) continue;

			const colorInfo = COLOR_MAP[ann.color] ?? COLOR_MAP.yellow;
			const rgb = hexToRgbUnit(colorInfo.hex);

			dict.set(PDFName.of("C"), pdfDoc.context.obj(rgb));
			dict.set(
				PDFName.of("M"),
				PDFString.of(formatPdfDate(ann.updatedAt || Date.now())),
			);
			// Clear any cached Appearance Stream (/AP) generated by external viewers
			// so readers regenerate visuals using the updated color/subtype.
			dict.delete(PDFName.of("AP"));

			if (ann.kind === "highlight") {
				dict.set(PDFName.of("Subtype"), PDFName.of("Highlight"));
				dict.set(PDFName.of("CA"), pdfDoc.context.obj(0.4));
			} else if (ann.kind === "underline") {
				dict.set(PDFName.of("Subtype"), PDFName.of("Underline"));
				dict.set(PDFName.of("CA"), pdfDoc.context.obj(1));
			} else {
				dict.set(PDFName.of("Subtype"), PDFName.of("Square"));
				dict.set(PDFName.of("CA"), pdfDoc.context.obj(0.9));
			}

			if (ann.comment) {
				dict.set(PDFName.of("Contents"), PDFHexString.fromText(ann.comment));
			} else if (ann.kind === "area") {
				dict.set(PDFName.of("Contents"), PDFHexString.fromText(DEFAULT_AREA_NOTE));
			} else {
				dict.delete(PDFName.of("Contents"));
			}

			updatedCount += 1;
		}
	}

	if (updatedCount === 0) return { bytes: null, updatedCount: 0 };

	ensureTrailerFingerprint(pdfDoc, { preserveFingerprint });
	const bytes = await pdfDoc.save();
	return { bytes, updatedCount };
}

export async function updateEmbeddedPdfNexusAnnotations(
	app: App,
	pdfFile: TFile,
	annotations: PdfAnnotation[],
	preserveFingerprint?: string,
): Promise<EmbeddedPdfMutationResult> {
	const sourceBytes = await app.vault.readBinary(pdfFile);
	const { bytes, updatedCount } = await updateEmbeddedPdfNexusAnnotationsBytes(
		sourceBytes,
		annotations,
		preserveFingerprint,
	);
	if (!bytes || updatedCount === 0) {
		return { affectedCount: 0, modified: false };
	}

	const outputBuffer = bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer;
	await app.vault.modifyBinary(pdfFile, outputBuffer);
	return { affectedCount: updatedCount, modified: true };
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
			stripPdfNexusAnnotsFromArray(pdfDoc, annotsArray);
			if (annotsArray.size() === 0 && pageAnns.length === 0) {
				page.node.delete(PDFName.of("Annots"));
				annotsArray = undefined;
			}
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
					includeComments && ann.comment ? ann.comment : DEFAULT_AREA_NOTE;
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

	// Preserve /ID[0] on overwrites so fingerprint & deep links stay stable;
	// assign a fresh /ID on copies so exported copies don't hijack the original PDF's shard.
	ensureTrailerFingerprint(pdfDoc, {
		preserveFingerprint: options.preserveFingerprint,
		regenerateFingerprint: options.regenerateFingerprint,
	});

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
		{
			...options,
			regenerateFingerprint:
				options.regenerateFingerprint ?? options.mode === "copy",
		},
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
