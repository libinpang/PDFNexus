export type AnnotationKind = "highlight" | "underline" | "area";

export type HighlightColorKey = "yellow" | "green" | "blue" | "purple" | "red";

export type ReaderTool = "select" | "highlight" | "underline" | "area";

export type AssetsLocationMode =
	| "folder"
	| "pdf-folder"
	| "pdf-subfolder"
	| "note-folder"
	| "note-subfolder"
	| "obsidian";

export interface NormalizedRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface AnnotationNoteLink {
	notePath: string;
	blockId: string;
	syncedAt: number;
}

export interface PdfAnnotation {
	id: string;
	pdfPath: string;
	page: number;
	kind: AnnotationKind;
	color: HighlightColorKey;
	text: string;
	comment: string;
	imagePath?: string;
	rects: NormalizedRect[];
	createdAt: number;
	updatedAt: number;
	noteLinks: AnnotationNoteLink[];
}

export interface PdfDocumentRecord {
	fingerprint?: string;
	pdfPath: string;
	lastOpenedPage?: number;
	lastPageOffsetRatio?: number;
	lastZoom?: number;
	lastNotePath?: string;
	annotations: PdfAnnotation[];
}

export interface PDFNexusSettings {
	sourceProperty: string;
	noteFolder: string;
	noteTemplateHeading: string;
	assetsLocationMode: AssetsLocationMode;
	assetsFolder: string;
	assetsSubfolder: string;
	autoSyncNewAnnotations: boolean;
	autoOpenPdfInNexus: boolean;
	deleteAnnotationsOnPdfDelete: boolean;
	defaultHighlightColor: HighlightColorKey;
	defaultZoom: number;
	includeNativePageLink: boolean;
	openLinkedNoteInSplit: boolean;
	showSidebarByDefault: boolean;
}

export interface PersistedData {
	version?: number;
	settings: PDFNexusSettings;
	/** Legacy v1 inline documents map (automatically migrated to per-PDF shards on load). */
	documents?: Record<string, PdfDocumentRecord>;
}

export interface HighlightColorOption {
	key: HighlightColorKey;
	label: string;
	hex: string;
	bgRgba: string;
	borderRgba: string;
}

// Minimal typed surface for Obsidian's bundled PDF.js runtime returned by loadPdfJs().
export interface PdfJsViewport {
	width: number;
	height: number;
	scale: number;
	rotation?: number;
	transform: number[];
	clone(params?: { scale?: number }): PdfJsViewport;
}

export interface PdfJsRenderTask {
	promise: Promise<void>;
	cancel(): void;
}

export interface PdfJsTextItem {
	str: string;
	dir: string;
	transform: number[];
	width: number;
	height: number;
	fontName: string;
	hasEOL?: boolean;
}

export interface PdfJsTextContent {
	items: PdfJsTextItem[];
	styles: Record<string, { fontFamily?: string; ascent?: number; descent?: number }>;
}

export interface PdfJsPageProxy {
	pageNumber: number;
	getViewport(params: { scale: number; rotation?: number }): PdfJsViewport;
	render(params: {
		canvasContext: CanvasRenderingContext2D;
		viewport: PdfJsViewport;
		transform?: number[];
	}): PdfJsRenderTask;
	getTextContent(params?: { includeMarkedContent?: boolean }): Promise<PdfJsTextContent>;
	cleanup?(): void;
}

export interface PdfJsDocumentProxy {
	numPages: number;
	fingerprints?: Array<string | null>;
	fingerprint?: string;
	getPage(pageNumber: number): Promise<PdfJsPageProxy>;
	destroy(): Promise<void>;
}

export interface PdfJsLoadingTask {
	promise: Promise<PdfJsDocumentProxy>;
	destroy(): Promise<void>;
}

export interface PdfJsTextLayerInstance {
	render(): Promise<void>;
	cancel?(): void;
}

export interface PdfJsGetDocumentParams {
	data: ArrayBuffer | Uint8Array;
	useSystemFonts?: boolean;
	disableFontFace?: boolean;
	ownerDocument?: Document;
	isEvalSupported?: boolean;
}

export interface PdfJsLib {
	getDocument(src: PdfJsGetDocumentParams): PdfJsLoadingTask;
	Util?: {
		transform(m1: number[], m2: number[]): number[];
	};
	TextLayer?: new (params: {
		textContentSource: PdfJsTextContent;
		container: HTMLElement;
		viewport: PdfJsViewport;
	}) => PdfJsTextLayerInstance;
	renderTextLayer?(params: {
		textContentSource: PdfJsTextContent;
		container: HTMLElement;
		viewport: PdfJsViewport;
		textDivs?: HTMLElement[];
	}): { promise: Promise<void>; cancel?: () => void };
}
