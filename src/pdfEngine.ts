import { App, TFile, loadPdfJs } from "obsidian";
import type {
	NormalizedRect,
	PdfJsDocumentProxy,
	PdfJsLib,
	PdfJsPageProxy,
	PdfJsTextContent,
	PdfJsViewport,
} from "./types";

let cachedPdfJs: PdfJsLib | null = null;

export async function getPdfJs(): Promise<PdfJsLib> {
	if (cachedPdfJs) return cachedPdfJs;
	const loaded = (await loadPdfJs()) as PdfJsLib;
	cachedPdfJs = loaded;
	return loaded;
}

export async function loadPdfDocument(
	app: App,
	file: TFile,
	ownerDocument?: Document,
	preloadedData?: ArrayBuffer | Uint8Array,
): Promise<PdfJsDocumentProxy> {
	const pdfjs = await getPdfJs();
	const data = preloadedData ?? (await app.vault.readBinary(file));
	const bytes =
		data instanceof Uint8Array
			? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
			: new Uint8Array(data);
	// Always disable @font-face injection (disableFontFace: true) so PDFNexus renders
	// embedded fonts directly as isolated canvas glyph paths. This prevents:
	// 1. Cross-PDF font-name collisions (e.g. g_d0_f1) with Obsidian's built-in PDF viewer
	//    or other open PDFs turning text into another PDF's glyphs (garbled CJK/symbols).
	// 2. Missing text in popped-out Obsidian windows where @font-face lives in main doc.
	// Note: getTextContent() (selection/search/highlights) is unaffected.
	const task = pdfjs.getDocument({
		data: bytes,
		useSystemFonts: true,
		disableFontFace: true,
		ownerDocument: ownerDocument ?? document,
		isEvalSupported: false,
	});
	return await task.promise;
}

export function extractPdfFingerprint(doc: PdfJsDocumentProxy): string | undefined {
	if (Array.isArray(doc.fingerprints)) {
		for (const fp of doc.fingerprints) {
			if (typeof fp === "string" && fp.trim()) {
				return fp.trim();
			}
		}
	}
	if (typeof doc.fingerprint === "string" && doc.fingerprint.trim()) {
		return doc.fingerprint.trim();
	}
	return undefined;
}

export async function computePdfFileFingerprint(
	app: App,
	file: TFile,
): Promise<string | undefined> {
	const pdfjs = await getPdfJs();
	const data = await app.vault.readBinary(file);
	const task = pdfjs.getDocument({
		data: new Uint8Array(data),
		useSystemFonts: true,
		disableFontFace: true,
		isEvalSupported: false,
	});
	try {
		const doc = await task.promise;
		const fp = extractPdfFingerprint(doc);
		await doc.destroy();
		return fp;
	} catch {
		try {
			await task.destroy();
		} catch {
			// Ignore cleanup failure
		}
		return undefined;
	}
}

function multiplyTransform(m1: number[], m2: number[]): number[] {
	const a1 = m1[0] ?? 1;
	const b1 = m1[1] ?? 0;
	const c1 = m1[2] ?? 0;
	const d1 = m1[3] ?? 1;
	const e1 = m1[4] ?? 0;
	const f1 = m1[5] ?? 0;

	const a2 = m2[0] ?? 1;
	const b2 = m2[1] ?? 0;
	const c2 = m2[2] ?? 0;
	const d2 = m2[3] ?? 1;
	const e2 = m2[4] ?? 0;
	const f2 = m2[5] ?? 0;

	return [
		a1 * a2 + c1 * b2,
		b1 * a2 + d1 * b2,
		a1 * c2 + c1 * d2,
		b1 * c2 + d1 * d2,
		a1 * e2 + c1 * f2 + e1,
		b1 * e2 + d1 * f2 + f1,
	];
}

let measureCtx: CanvasRenderingContext2D | null = null;

function getMeasureContext(): CanvasRenderingContext2D | null {
	if (measureCtx) return measureCtx;
	const canvas = document.createElement("canvas");
	measureCtx = canvas.getContext("2d");
	return measureCtx;
}

function getSafeAscent(rawAscent: number | undefined): number {
	if (typeof rawAscent !== "number" || !Number.isFinite(rawAscent)) {
		return 0.85;
	}
	if (rawAscent < 0.6) return 0.85;
	if (rawAscent > 1.1) return 1.0;
	return rawAscent;
}

function applyManualTextLayer(
	pdfjs: PdfJsLib,
	textContent: PdfJsTextContent,
	container: HTMLElement,
	viewport: PdfJsViewport,
): void {
	const utilTransform = pdfjs.Util?.transform
		? (m1: number[], m2: number[]) => pdfjs.Util!.transform(m1, m2)
		: multiplyTransform;
	const doc = container.ownerDocument ?? document;
	const win = doc.defaultView ?? window;
	const ctx = getMeasureContext();
	const fallbackFamily = win.getComputedStyle(container).fontFamily || "sans-serif";
	const fragment = doc.createDocumentFragment();

	for (const item of textContent.items) {
		if (!item.str) {
			if (item.hasEOL) {
				const br = doc.createElement("br");
				br.setAttribute("role", "presentation");
				fragment.appendChild(br);
			}
			continue;
		}

		const tx = utilTransform(viewport.transform, item.transform);
		const fontHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0);
		if (fontHeight <= 0.1) continue;

		const styleInfo = textContent.styles[item.fontName];
		const fontFamily = styleInfo?.fontFamily || fallbackFamily;
		const ascent = getSafeAscent(styleInfo?.ascent);
		const angle = Math.atan2(tx[1] ?? 0, tx[0] ?? 1);

		const baselineX = tx[4] ?? 0;
		const baselineY = tx[5] ?? 0;

		const span = doc.createElement("span");
		span.textContent = item.str;
		span.className = "pnx-text-span";
		span.style.left = `${baselineX}px`;
		span.style.top = `${baselineY - fontHeight * ascent}px`;
		span.style.fontSize = `${fontHeight}px`;
		span.style.fontFamily = fontFamily;
		span.style.lineHeight = "1";

		// Match exact PDF glyph run width so spans never overflow into adjacent columns.
		const targetWidth =
			item.width > 0
				? item.width * viewport.scale
				: Math.abs(Math.hypot(tx[0] ?? 0, tx[1] ?? 0));

		const transforms: string[] = [];
		if (Math.abs(angle) > 0.001) {
			transforms.push(`rotate(${angle}rad)`);
		}

		if (ctx && targetWidth > 0 && item.str.trim().length > 0) {
			ctx.font = `${fontHeight}px ${fontFamily}`;
			const measuredWidth = ctx.measureText(item.str).width;
			if (measuredWidth > 0.1) {
				const scaleX = targetWidth / measuredWidth;
				if (Number.isFinite(scaleX) && scaleX > 0.1 && scaleX < 10) {
					transforms.push(`scaleX(${scaleX.toFixed(4)})`);
				}
			}
		}

		if (transforms.length > 0) {
			span.style.transform = transforms.join(" ");
		}

		fragment.appendChild(span);

		if (item.hasEOL) {
			const br = doc.createElement("br");
			br.setAttribute("role", "presentation");
			fragment.appendChild(br);
		}
	}

	container.appendChild(fragment);
}

export async function renderTextLayerOverlay(
	pdfjs: PdfJsLib,
	textContent: PdfJsTextContent,
	container: HTMLElement,
	viewport: PdfJsViewport,
): Promise<void> {
	container.empty();
	const scaleStr = String(viewport.scale);
	container.setCssProps({
		"--scale-factor": scaleStr,
		"--total-scale-factor": scaleStr,
		"--scale-round-x": "1px",
		"--scale-round-y": "1px",
		width: `${viewport.width}px`,
		height: `${viewport.height}px`,
	});
	container.dataset.mainRotation = String(viewport.rotation ?? 0);

	// 1. Prefer PDF.js v4+ TextLayer class when exposed by Obsidian.
	if (typeof pdfjs.TextLayer === "function") {
		try {
			const textLayer = new pdfjs.TextLayer({
				container,
				textContentSource: textContent,
				viewport,
			});
			await textLayer.render();
			if (container.childElementCount > 0) {
				return;
			}
		} catch {
			container.empty();
		}
	}

	// 2. Fallback to PDF.js v3 renderTextLayer when available.
	if (typeof pdfjs.renderTextLayer === "function") {
		try {
			const task = pdfjs.renderTextLayer({
				textContentSource: textContent,
				container,
				viewport,
				textDivs: [],
			});
			await task.promise;
			if (container.childElementCount > 0) {
				return;
			}
		} catch {
			container.empty();
		}
	}

	// 3. Sub-pixel canvas-measured scaleX + ascent fallback.
	applyManualTextLayer(pdfjs, textContent, container, viewport);
}

export async function renderAreaSnapshotToPng(
	page: PdfJsPageProxy,
	rect: NormalizedRect,
	targetScale = 2.5,
): Promise<ArrayBuffer> {
	const viewport = page.getViewport({ scale: targetScale });
	const fullCanvas = document.createElement("canvas");
	fullCanvas.width = Math.max(1, Math.ceil(viewport.width));
	fullCanvas.height = Math.max(1, Math.ceil(viewport.height));

	const fullCtx = fullCanvas.getContext("2d");
	if (!fullCtx) {
		throw new Error("Could not acquire 2D canvas context");
	}
	fullCtx.fillStyle = "#ffffff";
	fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

	const renderTask = page.render({
		canvasContext: fullCtx,
		viewport,
	});
	await renderTask.promise;

	const sx = Math.max(0, Math.floor(rect.x * fullCanvas.width));
	const sy = Math.max(0, Math.floor(rect.y * fullCanvas.height));
	const sw = Math.max(1, Math.min(fullCanvas.width - sx, Math.ceil(rect.w * fullCanvas.width)));
	const sh = Math.max(1, Math.min(fullCanvas.height - sy, Math.ceil(rect.h * fullCanvas.height)));

	const cropCanvas = document.createElement("canvas");
	cropCanvas.width = sw;
	cropCanvas.height = sh;
	const cropCtx = cropCanvas.getContext("2d");
	if (!cropCtx) {
		throw new Error("Could not acquire crop canvas context");
	}
	cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

	const blob = await new Promise<Blob>((resolve, reject) => {
		cropCanvas.toBlob((result) => {
			if (result) {
				resolve(result);
			} else {
				reject(new Error("Failed to encode snapshot PNG"));
			}
		}, "image/png");
	});

	return await blob.arrayBuffer();
}

export interface SearchHit {
	page: number;
	snippet: string;
	matchIndexInPage: number;
}

export async function searchPdfPages(
	pdfDoc: PdfJsDocumentProxy,
	query: string,
	signal?: { cancelled: boolean },
): Promise<SearchHit[]> {
	const needle = query.trim().toLowerCase();
	if (!needle) return [];

	const hits: SearchHit[] = [];
	for (let p = 1; p <= pdfDoc.numPages; p++) {
		if (signal?.cancelled) return hits;
		const page = await pdfDoc.getPage(p);
		const textContent = await page.getTextContent();
		const joined = textContent.items.map((item) => item.str).join(" ");
		const lower = joined.toLowerCase();

		let startIdx = 0;
		let matchCount = 0;
		while (startIdx < lower.length) {
			const idx = lower.indexOf(needle, startIdx);
			if (idx === -1) break;
			const snippetStart = Math.max(0, idx - 32);
			const snippetEnd = Math.min(joined.length, idx + needle.length + 48);
			const prefix = snippetStart > 0 ? "…" : "";
			const suffix = snippetEnd < joined.length ? "…" : "";
			hits.push({
				page: p,
				snippet: `${prefix}${joined.slice(snippetStart, snippetEnd).trim()}${suffix}`,
				matchIndexInPage: matchCount,
			});
			matchCount += 1;
			startIdx = idx + Math.max(1, needle.length);
		}
	}
	return hits;
}

/**
 * Extracts text items whose bounding boxes overlap any of the provided
 * normalized viewport rectangles. Used when hydrating embedded PDFNexus
 * highlight/underline annotations from a PDF file.
 */
export async function extractTextInRects(
	pdfjs: PdfJsLib,
	page: PdfJsPageProxy,
	rects: NormalizedRect[],
): Promise<string> {
	if (rects.length === 0) return "";
	const viewport = page.getViewport({ scale: 1 });
	const vpW = viewport.width || 1;
	const vpH = viewport.height || 1;
	const textContent = await page.getTextContent();
	const utilTransform = pdfjs.Util?.transform
		? (m1: number[], m2: number[]) => pdfjs.Util!.transform(m1, m2)
		: multiplyTransform;

	const chunks: string[] = [];
	for (const item of textContent.items) {
		if (!item.str) continue;
		const tx = utilTransform(viewport.transform, item.transform);
		const fontHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0);
		if (fontHeight <= 0.1) continue;

		const styleInfo = textContent.styles[item.fontName];
		const ascent = getSafeAscent(styleInfo?.ascent);
		const itemX = (tx[4] ?? 0) / vpW;
		const itemY = ((tx[5] ?? 0) - fontHeight * ascent) / vpH;
		const itemW =
			(item.width > 0 ? item.width : Math.abs(Math.hypot(tx[0] ?? 0, tx[1] ?? 0))) /
			vpW;
		const itemH = fontHeight / vpH;

		const itemRight = itemX + itemW;
		const itemBottom = itemY + itemH;
		const itemCenterY = itemY + itemH * 0.5;

		let matched = false;
		for (const r of rects) {
			const rRight = r.x + r.w;
			const rBottom = r.y + r.h;
			const overlapX = Math.min(itemRight, rRight) - Math.max(itemX, r.x);
			const overlapY = Math.min(itemBottom, rBottom) - Math.max(itemY, r.y);
			if (
				overlapX > Math.min(itemW, r.w) * 0.15 &&
				(overlapY > Math.min(itemH, r.h) * 0.25 ||
					(itemCenterY >= r.y - 0.002 && itemCenterY <= rBottom + 0.002))
			) {
				matched = true;
				break;
			}
		}

		if (matched) {
			chunks.push(item.str);
		}
	}

	return chunks.join(" ").replace(/\s+/g, " ").trim();
}
