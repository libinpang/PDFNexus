import type { HighlightColorOption, PDFNexusSettings } from "./types";

export const VIEW_TYPE_PDF_NEXUS = "pdf-nexus-view";
export const PROTOCOL_ACTION = "pdf-nexus";
export const BLOCK_ID_PREFIX = "pnx-";

export const DEFAULT_SETTINGS: PDFNexusSettings = {
	sourceProperty: "related pdf",
	noteFolder: "",
	noteTemplateHeading: "",
	assetsFolder: "PDFNexus Assets",
	autoSyncNewAnnotations: true,
	autoOpenPdfInNexus: false,
	defaultHighlightColor: "yellow",
	defaultZoom: 1.25,
	includeNativePageLink: true,
	openLinkedNoteInSplit: true,
	showSidebarByDefault: true,
};

export const HIGHLIGHT_COLORS: HighlightColorOption[] = [
	{
		key: "yellow",
		label: "Yellow",
		hex: "#f5c518",
		bgRgba: "rgba(245, 197, 24, 0.34)",
		borderRgba: "rgba(217, 164, 6, 0.9)",
	},
	{
		key: "green",
		label: "Green",
		hex: "#3fb950",
		bgRgba: "rgba(63, 185, 80, 0.28)",
		borderRgba: "rgba(46, 160, 67, 0.9)",
	},
	{
		key: "blue",
		label: "Blue",
		hex: "#4c9aff",
		bgRgba: "rgba(76, 154, 255, 0.28)",
		borderRgba: "rgba(38, 132, 255, 0.9)",
	},
	{
		key: "purple",
		label: "Purple",
		hex: "#a371f7",
		bgRgba: "rgba(163, 113, 247, 0.28)",
		borderRgba: "rgba(137, 87, 229, 0.9)",
	},
	{
		key: "red",
		label: "Red",
		hex: "#f85149",
		bgRgba: "rgba(248, 81, 73, 0.26)",
		borderRgba: "rgba(218, 54, 51, 0.9)",
	},
];

export const COLOR_MAP: Record<HighlightColorOption["key"], HighlightColorOption> =
	HIGHLIGHT_COLORS.reduce(
		(acc, color) => {
			acc[color.key] = color;
			return acc;
		},
		{} as Record<HighlightColorOption["key"], HighlightColorOption>,
	);

export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function generateShortId(): string {
	const bytes = new Uint8Array(4);
	crypto.getRandomValues(bytes);
	return Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export function getBlockId(annotationId: string): string {
	return `${BLOCK_ID_PREFIX}${annotationId}`;
}
