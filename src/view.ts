import {
	ItemView,
	Menu,
	Notice,
	TFile,
	WorkspaceLeaf,
	normalizePath,
	setIcon,
} from "obsidian";
import { COLOR_MAP, HIGHLIGHT_COLORS, VIEW_TYPE_PDF_NEXUS } from "./constants";
import {
	AnnotationCommentModal,
	ConfirmModal,
	CreateLinkedNoteModal,
	ExportPdfAnnotationsModal,
	LinkExistingNoteModal,
	PdfPickerModal,
} from "./modals";
import {
	buildPdfDeepLink,
	createLinkedNote,
	findLinkedNotes,
	linkNoteToPdfFrontmatter,
	openLinkedNote,
	openNoteAtAnnotation,
	reconcileDocumentNoteLinks,
	saveAnnotationImage,
	syncAnnotationToNote,
} from "./noteSync";
import {
	SearchHit,
	extractPdfFingerprint,
	extractTextInRects,
	getPdfJs,
	loadPdfDocument,
	renderAreaSnapshotToPng,
	renderTextLayerOverlay,
	searchPdfPages,
} from "./pdfEngine";
import {
	EmbeddedPdfNexusAnnotation,
	exportAnnotationsToVaultPdf,
	inspectAndStripEmbeddedPdfNexusAnnotations,
	removeEmbeddedPdfNexusAnnotations,
	updateEmbeddedPdfNexusAnnotations,
} from "./pdfExport";
import type { PDFNexusStore } from "./store";
import type {
	AnnotationKind,
	HighlightColorKey,
	NormalizedRect,
	PdfAnnotation,
	PdfJsDocumentProxy,
	PdfJsLib,
	PdfJsRenderTask,
	ReaderTool,
} from "./types";

interface PageSlot {
	pageNumber: number;
	wrapperEl: HTMLElement;
	canvasEl: HTMLCanvasElement;
	textLayerEl: HTMLElement;
	searchLayerEl: HTMLElement;
	overlayLayerEl: HTMLElement;
	drawLayerEl: HTMLElement;
	baseWidth: number;
	baseHeight: number;
	renderedScale: number | null;
	renderTask: PdfJsRenderTask | null;
	renderToken: number;
	isRendering: boolean;
}

type SidebarFilter = "all" | "text" | "area" | "unsynced";

function mergeLineRects(rects: NormalizedRect[]): NormalizedRect[] {
	if (rects.length <= 1) return rects;
	const sorted = [...rects].sort((a, b) => {
		if (Math.abs(a.y - b.y) > 0.008) return a.y - b.y;
		return a.x - b.x;
	});
	const merged: NormalizedRect[] = [];
	for (const rect of sorted) {
		const prev = merged[merged.length - 1];
		if (
			prev &&
			Math.abs(prev.y - rect.y) < Math.max(prev.h, rect.h) * 0.45 &&
			rect.x <= prev.x + prev.w + 0.012
		) {
			const right = Math.max(prev.x + prev.w, rect.x + rect.w);
			const bottom = Math.max(prev.y + prev.h, rect.y + rect.h);
			prev.x = Math.min(prev.x, rect.x);
			prev.y = Math.min(prev.y, rect.y);
			prev.w = right - prev.x;
			prev.h = bottom - prev.y;
		} else {
			merged.push({ ...rect });
		}
	}
	return merged;
}

export class PDFNexusView extends ItemView {
	private currentFile: TFile | null = null;
	private currentFingerprint: string | undefined = undefined;
	private pdfJs: PdfJsLib | null = null;
	private pdfDoc: PdfJsDocumentProxy | null = null;
	private renderedOwnerDoc: Document | null = null;
	private pageSlots: PageSlot[] = [];
	private intersectionObserver: IntersectionObserver | null = null;
	private unsubscribeStore: (() => void) | null = null;

	private zoom = 1.25;
	private currentPage = 1;
	private totalPages = 0;
	private activeTool: ReaderTool = "select";
	private activeColor: HighlightColorKey = "yellow";
	private sidebarOpen = true;
	private sidebarFilter: SidebarFilter = "all";
	private selectedAnnotationId: string | null = null;
	private pulsedAnnotationId: string | null = null;
	private multiSelectMode = false;
	private selectedIds: Set<string> = new Set();
	private lastSelectedAnchorId: string | null = null;
	private visibleAnnotationIds: string[] = [];

	private linkedNotes: TFile[] = [];
	private activeNotePath: string | null = null;

	private searchOpen = false;
	private searchQuery = "";
	private searchHits: SearchHit[] = [];
	private searchActiveIdx = -1;
	private searchCancel: { cancelled: boolean } | null = null;

	private pendingOpenPage: number | null = null;
	private pendingAnnotationId: string | null = null;
	private pendingRestore: {
		page: number;
		offsetRatio: number;
		annotationId: string | null;
	} | null = null;
	private isRestoringPosition = false;
	private scrollerResizeObserver: ResizeObserver | null = null;
	private loadToken = 0;
	private embeddedPdfNexusIds: Set<string> = new Set();
	private strippedEmbeddedForDisplay = false;
	private pdfWriteChain: Promise<void> = Promise.resolve();

	// UI elements
	private toolbarEl!: HTMLElement;
	private searchBarEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private searchStatusEl!: HTMLElement;
	private searchResultsEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private stageEl!: HTMLElement;
	private scrollerEl!: HTMLElement;
	private pagesHostEl!: HTMLElement;
	private sidebarEl!: HTMLElement;
	private sidebarListEl!: HTMLElement;
	private linkedNotesEl!: HTMLElement;
	private syncBarEl!: HTMLElement;
	private batchBarEl!: HTMLElement;
	private filterRowEl!: HTMLElement;
	private pageInputEl!: HTMLInputElement;
	private totalPagesEl!: HTMLElement;
	private zoomLabelEl!: HTMLElement;
	private autoSyncBtnEl!: HTMLElement;
	private toolButtons: Map<ReaderTool, HTMLButtonElement> = new Map();
	private colorButtons: Map<HighlightColorKey, HTMLButtonElement> = new Map();
	private selectionToolbarEl: HTMLElement | null = null;
	private selectionToolbarCleanup: (() => void) | null = null;
	private popoverEl: HTMLElement | null = null;
	private popoverAnnotationId: string | null = null;
	private popoverCleanup: (() => void) | null = null;
	private pagePointerDown: {
		x: number;
		y: number;
		popoverAnnId: string | null;
	} | null = null;
	private suppressNextAnnotationClick = false;

	// Drag state for area capture
	private dragState: {
		pageNumber: number;
		drawLayerEl: HTMLElement;
		startX: number;
		startY: number;
		rectEl: HTMLElement;
		currentRect: NormalizedRect | null;
	} | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly store: PDFNexusStore,
		private readonly openInNativePdf: (file: TFile, page?: number) => Promise<void>,
	) {
		super(leaf);
		this.activeColor = this.store.settings.defaultHighlightColor;
		this.zoom = this.store.settings.defaultZoom;
		this.sidebarOpen = this.store.settings.showSidebarByDefault;
	}

	getViewType(): string {
		return VIEW_TYPE_PDF_NEXUS;
	}

	getDisplayText(): string {
		return this.currentFile ? `PDFNexus: ${this.currentFile.basename}` : "PDFNexus";
	}

	getIcon(): string {
		return "file-text";
	}

	private getDoc(): Document {
		return this.contentEl.ownerDocument ?? document;
	}

	private getWin(): Window {
		return this.getDoc().defaultView ?? window;
	}

	getCurrentFile(): TFile | null {
		return this.currentFile;
	}

	getState(): Record<string, unknown> {
		return {
			file: this.currentFile?.path ?? null,
		};
	}

	async setState(
		state: { file?: unknown; targetPage?: unknown },
		result: { history: boolean },
	): Promise<void> {
		await super.setState(state, result);
		const filePath = typeof state.file === "string" ? state.file : null;
		const targetPage =
			typeof state.targetPage === "number" ? state.targetPage : undefined;
		if (filePath) {
			const file = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
			if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
				await this.loadPdfFile(file, targetPage);
				return;
			}
		}
		this.renderEmptyState();
	}

	async onOpen(): Promise<void> {
		await Promise.resolve();
		this.contentEl.empty();
		this.contentEl.addClass("pnx-root");

		this.buildToolbar();

		this.bodyEl = this.contentEl.createDiv({ cls: "pnx-body" });
		this.stageEl = this.bodyEl.createDiv({ cls: "pnx-reader-stage" });
		this.buildSearchBar();
		this.scrollerEl = this.stageEl.createDiv({ cls: "pnx-scroller" });
		this.pagesHostEl = this.scrollerEl.createDiv({ cls: "pnx-pages" });

		this.sidebarEl = this.bodyEl.createDiv({ cls: "pnx-sidebar" });
		if (!this.sidebarOpen) {
			this.sidebarEl.addClass("is-hidden");
		}
		this.buildSidebar();

		this.unsubscribeStore = this.store.onChange(() => {
			this.refreshLinkedNotesUi();
			this.refreshAllOverlays();
			this.renderSidebarAnnotations();
			this.updateAutoSyncButton();
		});

		this.registerDomEvent(this.scrollerEl, "scroll", () => {
			this.hideSelectionToolbar();
			this.hidePopover();
			this.updateCurrentPageFromScroll();
		});

		this.registerDomEvent(this.pagesHostEl, "mousedown", (evt) => {
			this.suppressNextAnnotationClick = false;
			if (evt.button !== 0 || this.activeTool === "area") {
				this.pagePointerDown = null;
				return;
			}
			this.pagePointerDown = {
				x: evt.clientX,
				y: evt.clientY,
				popoverAnnId: this.popoverAnnotationId,
			};
		});

		this.registerDomEvent(this.pagesHostEl, "mouseup", (evt) => {
			if (this.dragState) return;
			this.handleTextSelection(evt);
		});

		this.registerDomEvent(this.pagesHostEl, "click", (evt) => {
			this.handlePageAnnotationClick(evt);
		});

		this.registerDomEvent(this.contentEl, "mousedown", (evt) => {
			const target = evt.target as Element | null;
			if (!target) return;
			if (
				this.selectedAnnotationId &&
				!target.closest(".pnx-popover") &&
				!target.closest(".pnx-ann-card") &&
				!target.closest(".pnx-modal")
			) {
				const pageEl = target.closest<HTMLElement>(".pnx-page");
				if (pageEl && this.hitTestAnnotationAtPoint(evt.clientX, evt.clientY, pageEl)) {
					return;
				}
				this.selectedAnnotationId = null;
				this.refreshAllOverlays();
				this.renderSidebarAnnotations();
			}
		});

		this.registerDomEvent(this.contentEl, "keydown", (evt) => {
			if ((evt.metaKey || evt.ctrlKey) && evt.key.toLowerCase() === "f") {
				evt.preventDefault();
				this.toggleSearch(true);
			} else if (evt.key === "Escape") {
				this.hideSelectionToolbar();
				this.hidePopover();
				if (this.searchOpen) {
					this.toggleSearch(false);
				} else if (this.multiSelectMode || this.selectedIds.size > 0) {
					this.exitMultiSelectMode();
				}
			}
		});

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (this.currentFile && file.extension === "md") {
					this.refreshLinkedNotes();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", () => {
				if (this.currentFile) {
					this.refreshLinkedNotes();
					this.renderSidebarAnnotations();
					this.updateHeaderTitle();
				}
			}),
		);

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				if (
					this.currentFile &&
					this.pdfDoc &&
					this.renderedOwnerDoc &&
					this.renderedOwnerDoc !== this.getDoc()
				) {
					// Tab moved between main window and a popout window: rebind PDF.js
					// document, font loading, canvas ownership, and IntersectionObserver.
					this.persistCurrentReadingPosition();
					const file = this.currentFile;
					void this.loadPdfFile(file, undefined, undefined, true);
					return;
				}
				this.tryApplyPendingRestore();
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf === this.leaf) {
					this.tryApplyPendingRestore();
				}
			}),
		);

		if (typeof ResizeObserver !== "undefined") {
			this.scrollerResizeObserver = new ResizeObserver(() => {
				if (this.pendingRestore && this.scrollerEl.clientHeight > 0) {
					this.tryApplyPendingRestore();
				}
			});
			this.scrollerResizeObserver.observe(this.scrollerEl);
		}

		if (!this.currentFile) {
			this.renderEmptyState();
		}
	}

	async onClose(): Promise<void> {
		this.persistCurrentReadingPosition();
		void this.store.flushDirtyShards();
		this.scrollerResizeObserver?.disconnect();
		this.scrollerResizeObserver = null;
		this.pendingRestore = null;
		this.unsubscribeStore?.();
		this.unsubscribeStore = null;
		this.hideSelectionToolbar();
		this.hidePopover();
		await this.teardownPdf();
	}

	private updateHeaderTitle(): void {
		(this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
	}

	private buildToolbar(): void {
		this.toolbarEl = this.contentEl.createDiv({ cls: "pnx-toolbar" });

		// Left group: Open + Page nav + Zoom
		const left = this.toolbarEl.createDiv({ cls: "pnx-toolbar-group" });

		this.makeIconButton(left, "folder-open", "Open PDF", () => {
			new PdfPickerModal(this.app, (file) => {
				void this.loadPdfFile(file);
			}).open();
		});

		left.createDiv({ cls: "pnx-sep" });

		this.makeIconButton(left, "chevron-up", "Previous page", () => {
			this.goToPage(this.currentPage - 1);
		});

		this.pageInputEl = left.createEl("input", {
			cls: "pnx-page-input",
			attr: { type: "number", min: "1", value: "1", "aria-label": "Current page" },
		});
		this.pageInputEl.addEventListener("change", () => {
			const val = Number.parseInt(this.pageInputEl.value, 10);
			if (!Number.isNaN(val)) this.goToPage(val);
		});
		this.pageInputEl.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				const val = Number.parseInt(this.pageInputEl.value, 10);
				if (!Number.isNaN(val)) this.goToPage(val);
			}
		});

		this.totalPagesEl = left.createSpan({ cls: "pnx-page-total", text: "/ 0" });

		this.makeIconButton(left, "chevron-down", "Next page", () => {
			this.goToPage(this.currentPage + 1);
		});

		left.createDiv({ cls: "pnx-sep" });

		this.makeIconButton(left, "zoom-out", "Zoom out", () => {
			this.setZoom(this.zoom - 0.15);
		});

		this.zoomLabelEl = left.createEl("button", {
			cls: "pnx-zoom-btn",
			text: `${Math.round(this.zoom * 100)}%`,
			attr: { type: "button", title: "Click to fit width" },
		});
		this.zoomLabelEl.addEventListener("click", () => {
			this.fitToWidth();
		});

		this.makeIconButton(left, "zoom-in", "Zoom in", () => {
			this.setZoom(this.zoom + 0.15);
		});

		// Center group: Tools + Colors
		const center = this.toolbarEl.createDiv({ cls: "pnx-toolbar-group" });

		const toolDefs: Array<{ tool: ReaderTool; icon: string; title: string }> = [
			{ tool: "select", icon: "mouse-pointer-2", title: "Select text" },
			{ tool: "highlight", icon: "highlighter", title: "Highlight text" },
			{ tool: "underline", icon: "underline", title: "Underline text" },
			{ tool: "area", icon: "crop", title: "Capture area image" },
		];
		for (const def of toolDefs) {
			const btn = this.makeIconButton(center, def.icon, def.title, () => {
				this.setTool(def.tool);
			});
			if (def.tool === this.activeTool) btn.addClass("is-active");
			this.toolButtons.set(def.tool, btn);
		}

		center.createDiv({ cls: "pnx-sep" });

		const colorWrap = center.createDiv({ cls: "pnx-color-group" });
		for (const opt of HIGHLIGHT_COLORS) {
			const dot = colorWrap.createEl("button", {
				cls: "pnx-color-dot",
				attr: { type: "button", title: opt.label, "aria-label": opt.label },
			});
			dot.style.backgroundColor = opt.hex;
			if (opt.key === this.activeColor) dot.addClass("is-active");
			dot.addEventListener("click", () => {
				this.setColor(opt.key);
			});
			this.colorButtons.set(opt.key, dot);
		}

		// Right group: Search + Auto-sync + Native view + Sidebar
		const right = this.toolbarEl.createDiv({ cls: "pnx-toolbar-group" });

		this.makeIconButton(right, "search", "Search in PDF", () => {
			this.toggleSearch(!this.searchOpen);
		});

		this.autoSyncBtnEl = right.createEl("button", {
			cls: "pnx-pill-btn",
			attr: { type: "button", title: "Toggle automatic sync to linked note" },
		});
		this.autoSyncBtnEl.addEventListener("click", () => {
			void this.store.updateSettings({
				autoSyncNewAnnotations: !this.store.settings.autoSyncNewAnnotations,
			});
			this.updateAutoSyncButton();
			new Notice(
				this.store.settings.autoSyncNewAnnotations
					? "Auto-sync to linked note enabled."
					: "Auto-sync paused. New annotations stay local until synced.",
			);
		});
		this.updateAutoSyncButton();

		this.makeIconButton(right, "download", "Export annotations to PDF", () => {
			this.openExportPdfModal();
		});

		this.makeIconButton(right, "external-link", "Open in Obsidian PDF viewer", () => {
			if (this.currentFile) {
				const targetFile = this.currentFile;
				const targetPage = this.currentPage;
				void this.pdfWriteChain.then(() =>
					this.openInNativePdf(targetFile, targetPage),
				);
			}
		});

		this.makeIconButton(right, "panel-right", "Toggle annotations sidebar", () => {
			this.sidebarOpen = !this.sidebarOpen;
			this.sidebarEl.toggleClass("is-hidden", !this.sidebarOpen);
		});
	}

	private updateAutoSyncButton(): void {
		if (!this.autoSyncBtnEl) return;
		this.autoSyncBtnEl.empty();
		const enabled = this.store.settings.autoSyncNewAnnotations;
		this.autoSyncBtnEl.toggleClass("is-active", enabled);
		const iconSpan = this.autoSyncBtnEl.createSpan({ cls: "pnx-pill-icon" });
		setIcon(iconSpan, enabled ? "refresh-cw" : "pause");
		this.autoSyncBtnEl.createSpan({ text: enabled ? "Auto-sync" : "Manual sync" });
	}

	private buildSearchBar(): void {
		this.searchBarEl = this.stageEl.createDiv({ cls: "pnx-search-bar is-hidden" });

		const row = this.searchBarEl.createDiv({ cls: "pnx-search-row" });
		this.searchInputEl = row.createEl("input", {
			cls: "pnx-search-input",
			attr: { type: "text", placeholder: "Search PDF…" },
		});
		this.searchStatusEl = row.createSpan({ cls: "pnx-search-status", text: "" });

		this.makeIconButton(row, "chevron-up", "Previous match", () => {
			this.stepSearchHit(-1);
		});
		this.makeIconButton(row, "chevron-down", "Next match", () => {
			this.stepSearchHit(1);
		});
		this.makeIconButton(row, "x", "Close search", () => {
			this.toggleSearch(false);
		});

		this.searchResultsEl = this.searchBarEl.createDiv({ cls: "pnx-search-results" });

		this.searchInputEl.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				if (this.searchHits.length > 0 && !evt.shiftKey) {
					this.stepSearchHit(1);
				} else if (this.searchHits.length > 0 && evt.shiftKey) {
					this.stepSearchHit(-1);
				} else {
					void this.runSearch(this.searchInputEl.value);
				}
			}
		});

		let searchDebounce: number | null = null;
		this.searchInputEl.addEventListener("input", () => {
			if (searchDebounce !== null) window.clearTimeout(searchDebounce);
			searchDebounce = window.setTimeout(() => {
				void this.runSearch(this.searchInputEl.value);
			}, 220);
		});
	}

	private toggleSearch(open: boolean): void {
		this.searchOpen = open;
		this.searchBarEl.toggleClass("is-hidden", !open);
		if (open) {
			window.setTimeout(() => {
				this.searchInputEl.focus();
				this.searchInputEl.select();
			}, 20);
			if (this.searchQuery) {
				this.refreshAllSearchHighlights();
			}
		} else {
			if (this.searchCancel) {
				this.searchCancel.cancelled = true;
			}
			this.clearAllSearchHighlights();
		}
	}

	private renderSnippetWithHighlight(parent: HTMLElement, snippet: string, query: string): void {
		const trimmed = query.trim();
		if (!trimmed) {
			parent.setText(snippet);
			return;
		}
		const lowerSnippet = snippet.toLowerCase();
		const lowerQuery = trimmed.toLowerCase();
		let cursor = 0;
		while (cursor < snippet.length) {
			const idx = lowerSnippet.indexOf(lowerQuery, cursor);
			if (idx === -1) {
				parent.appendText(snippet.slice(cursor));
				break;
			}
			if (idx > cursor) {
				parent.appendText(snippet.slice(cursor, idx));
			}
			parent.createEl("mark", {
				cls: "pnx-snippet-mark",
				text: snippet.slice(idx, idx + trimmed.length),
			});
			cursor = idx + trimmed.length;
		}
	}

	private async runSearch(query: string): Promise<void> {
		if (this.searchCancel) {
			this.searchCancel.cancelled = true;
		}
		this.searchResultsEl.empty();
		this.searchHits = [];
		this.searchActiveIdx = -1;
		this.searchQuery = query.trim();

		if (!this.searchQuery || !this.pdfDoc) {
			this.searchStatusEl.setText("");
			this.clearAllSearchHighlights();
			return;
		}

		const token = { cancelled: false };
		this.searchCancel = token;
		this.searchStatusEl.setText("…");

		const hits = await searchPdfPages(this.pdfDoc, this.searchQuery, token);
		if (token.cancelled) return;

		this.searchHits = hits;
		if (hits.length === 0) {
			this.searchStatusEl.setText("0 / 0");
			this.clearAllSearchHighlights();
			return;
		}

		for (let i = 0; i < Math.min(hits.length, 40); i++) {
			const hit = hits[i]!;
			const item = this.searchResultsEl.createDiv({ cls: "pnx-search-hit" });
			item.createSpan({ cls: "pnx-search-hit-page", text: `p.${hit.page}` });
			const snippetEl = item.createSpan({ cls: "pnx-search-hit-snippet" });
			this.renderSnippetWithHighlight(snippetEl, hit.snippet, this.searchQuery);
			item.addEventListener("click", () => {
				this.searchActiveIdx = i;
				void this.highlightAndScrollToActiveSearchHit();
			});
		}

		this.searchActiveIdx = 0;
		await this.highlightAndScrollToActiveSearchHit();
	}

	private stepSearchHit(delta: number): void {
		if (this.searchHits.length === 0) return;
		this.searchActiveIdx =
			(this.searchActiveIdx + delta + this.searchHits.length) % this.searchHits.length;
		void this.highlightAndScrollToActiveSearchHit();
	}

	private async highlightAndScrollToActiveSearchHit(): Promise<void> {
		if (this.searchHits.length === 0 || this.searchActiveIdx < 0) return;
		const hit = this.searchHits[this.searchActiveIdx];
		if (!hit) return;

		this.searchStatusEl.setText(
			`${this.searchActiveIdx + 1} / ${this.searchHits.length}`,
		);
		const items = this.searchResultsEl.querySelectorAll(".pnx-search-hit");
		items.forEach((el, idx) => {
			el.classList.toggle("is-active", idx === this.searchActiveIdx);
			if (idx === this.searchActiveIdx && el instanceof HTMLElement) {
				el.scrollIntoView({ block: "nearest" });
			}
		});

		const slot = this.pageSlots[hit.page - 1];
		if (!slot) {
			this.goToPage(hit.page);
			return;
		}

		this.currentPage = hit.page;
		this.pageInputEl.value = String(hit.page);

		if (slot.renderedScale !== this.zoom) {
			slot.wrapperEl.scrollIntoView({ behavior: "auto", block: "start" });
			await this.renderPage(slot);
		}

		this.refreshAllSearchHighlights();
		const activeMatchEl = slot.searchLayerEl.querySelector(".pnx-search-match.is-active");
		if (activeMatchEl instanceof HTMLElement) {
			activeMatchEl.scrollIntoView({ behavior: "smooth", block: "center" });
		} else {
			slot.wrapperEl.scrollIntoView({ behavior: "smooth", block: "start" });
		}
	}

	private clearAllSearchHighlights(): void {
		for (const slot of this.pageSlots) {
			slot.searchLayerEl.empty();
		}
	}

	private refreshAllSearchHighlights(): void {
		for (const slot of this.pageSlots) {
			this.renderSearchHighlightsForPage(slot);
		}
	}

	private renderSearchHighlightsForPage(slot: PageSlot): void {
		slot.searchLayerEl.empty();
		const needle = this.searchQuery.trim().toLowerCase();
		if (!this.searchOpen || !needle || slot.renderedScale === null) return;

		const doc = this.getDoc();
		const nodes: Array<{ node: Text; start: number; end: number }> = [];
		const walker = doc.createTreeWalker(slot.textLayerEl, NodeFilter.SHOW_TEXT);
		let fullText = "";
		let current = walker.nextNode();
		while (current) {
			const textNode = current as Text;
			const value = textNode.nodeValue ?? "";
			if (value.length > 0) {
				const start = fullText.length;
				fullText += value;
				nodes.push({ node: textNode, start, end: fullText.length });
			}
			current = walker.nextNode();
		}
		if (!fullText) return;

		const lowerFull = fullText.toLowerCase();
		const pageBounds = slot.wrapperEl.getBoundingClientRect();
		if (pageBounds.width <= 0 || pageBounds.height <= 0) return;

		const activeHit = this.searchHits[this.searchActiveIdx];
		const activeMatchIdxOnPage =
			activeHit && activeHit.page === slot.pageNumber
				? activeHit.matchIndexInPage
				: -1;

		const resolveOffset = (charIdx: number): { node: Text; offset: number } | null => {
			for (const entry of nodes) {
				if (charIdx >= entry.start && charIdx <= entry.end) {
					return { node: entry.node, offset: charIdx - entry.start };
				}
			}
			return null;
		};

		let searchFrom = 0;
		let matchIdx = 0;
		let paintedActive = false;
		const matchEls: HTMLElement[] = [];

		while (searchFrom < lowerFull.length) {
			const foundIdx = lowerFull.indexOf(needle, searchFrom);
			if (foundIdx === -1) break;
			const startPos = resolveOffset(foundIdx);
			const endPos = resolveOffset(foundIdx + needle.length);
			if (startPos && endPos) {
				const range = doc.createRange();
				range.setStart(startPos.node, startPos.offset);
				range.setEnd(endPos.node, endPos.offset);
				const clientRects = Array.from(range.getClientRects()).filter(
					(r) => r.width > 1 && r.height > 1,
				);
				const isActive = matchIdx === activeMatchIdxOnPage;
				if (isActive) paintedActive = true;
				for (const r of clientRects) {
					const el = slot.searchLayerEl.createDiv({
						cls: `pnx-search-match${isActive ? " is-active" : ""}`,
					});
					el.style.left = `${((r.left - pageBounds.left) / pageBounds.width) * 100}%`;
					el.style.top = `${((r.top - pageBounds.top) / pageBounds.height) * 100}%`;
					el.style.width = `${(r.width / pageBounds.width) * 100}%`;
					el.style.height = `${(r.height / pageBounds.height) * 100}%`;
					matchEls.push(el);
				}
			}
			matchIdx += 1;
			searchFrom = foundIdx + Math.max(1, needle.length);
		}

		// Fallback highlight first match on page if DOM/textContent whitespace differed slightly.
		if (activeMatchIdxOnPage >= 0 && !paintedActive && matchEls[0]) {
			matchEls[0].addClass("is-active");
		}
	}

	private buildSidebar(): void {
		this.linkedNotesEl = this.sidebarEl.createDiv({ cls: "pnx-linked-notes" });
		this.syncBarEl = this.sidebarEl.createDiv({ cls: "pnx-sync-bar" });
		this.filterRowEl = this.sidebarEl.createDiv({ cls: "pnx-filter-row" });
		this.batchBarEl = this.sidebarEl.createDiv({ cls: "pnx-batch-bar is-hidden" });
		this.sidebarListEl = this.sidebarEl.createDiv({ cls: "pnx-ann-list" });
		this.renderFilterRow();
	}

	private renderFilterRow(): void {
		this.filterRowEl.empty();
		const track = this.filterRowEl.createDiv({ cls: "pnx-filter-track" });
		const filters: Array<{ key: SidebarFilter; label: string }> = [
			{ key: "all", label: "All" },
			{ key: "text", label: "Text" },
			{ key: "area", label: "Images" },
			{ key: "unsynced", label: "Unsynced" },
		];
		for (const f of filters) {
			const btn = track.createEl("button", {
				cls: `pnx-filter-btn${this.sidebarFilter === f.key ? " is-active" : ""}`,
				text: f.label,
				attr: { type: "button" },
			});
			btn.addEventListener("click", () => {
				this.sidebarFilter = f.key;
				this.renderFilterRow();
				this.renderSidebarAnnotations();
			});
		}

		const selectToggleBtn = this.makeIconButton(
			this.filterRowEl,
			"list-checks",
			this.multiSelectMode ? "Exit multi-select" : "Select multiple annotations",
			() => {
				if (this.multiSelectMode) {
					this.exitMultiSelectMode();
				} else {
					this.multiSelectMode = true;
					this.renderFilterRow();
					this.renderSidebarAnnotations();
				}
			},
		);
		selectToggleBtn.addClass("pnx-select-toggle-btn");
		selectToggleBtn.toggleClass("is-active", this.multiSelectMode);
	}

	private makeIconButton(
		parent: HTMLElement,
		icon: string,
		title: string,
		onClick: (evt: MouseEvent) => void,
	): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls: "pnx-icon-btn",
			attr: { type: "button", title, "aria-label": title },
		});
		setIcon(btn, icon);
		btn.addEventListener("click", (evt) => {
			evt.stopPropagation();
			onClick(evt);
		});
		return btn;
	}

	private setTool(tool: ReaderTool): void {
		this.activeTool = tool;
		this.hideSelectionToolbar();
		for (const [k, btn] of this.toolButtons.entries()) {
			btn.toggleClass("is-active", k === tool);
		}
		this.pagesHostEl.toggleClass("is-area-tool", tool === "area");
	}

	private setColor(color: HighlightColorKey): void {
		this.activeColor = color;
		for (const [k, btn] of this.colorButtons.entries()) {
			btn.toggleClass("is-active", k === color);
		}
	}

	private renderEmptyState(): void {
		this.pagesHostEl.empty();
		const empty = this.pagesHostEl.createDiv({ cls: "pnx-empty" });
		const iconEl = empty.createDiv({ cls: "pnx-empty-icon" });
		setIcon(iconEl, "file-text");
		empty.createEl("h3", { text: "Open a PDF in PDFNexus" });
		empty.createEl("p", {
			text: "Highlight passages, add comments, capture figures, and link them bidirectionally to your notes.",
		});
		const btn = empty.createEl("button", { text: "Choose PDF file", cls: "mod-cta" });
		btn.addEventListener("click", () => {
			new PdfPickerModal(this.app, (file) => {
				void this.loadPdfFile(file);
			}).open();
		});
		this.refreshLinkedNotesUi();
		this.renderSidebarAnnotations();
	}

	async loadPdfFile(
		file: TFile,
		targetPage?: number,
		focusAnnotationId?: string,
		forceReload = false,
	): Promise<void> {
		const token = ++this.loadToken;
		this.pendingOpenPage = targetPage ?? null;
		this.pendingAnnotationId = focusAnnotationId ?? null;

		const isSameFile =
			!forceReload &&
			this.currentFile?.path === file.path &&
			this.pdfDoc !== null &&
			this.renderedOwnerDoc === this.getDoc();
		if (isSameFile) {
			if (targetPage) {
				this.goToPage(targetPage);
			}
			if (focusAnnotationId) {
				this.focusAnnotation(focusAnnotationId);
			}
			return;
		}

		if (this.currentFile && this.pdfDoc && this.currentFile.path !== file.path) {
			this.persistCurrentReadingPosition();
		}

		await this.teardownPdf();
		this.isRestoringPosition = true;
		this.pendingRestore = null;
		this.currentFile = file;
		this.currentFingerprint = undefined;
		this.multiSelectMode = false;
		this.selectedIds.clear();
		this.lastSelectedAnchorId = null;
		this.selectedAnnotationId = null;
		this.renderFilterRow();
		this.updateHeaderTitle();

		let docRecord = this.store.getDocument(file.path);
		if (docRecord?.lastZoom) {
			this.zoom = docRecord.lastZoom;
		} else {
			this.zoom = this.store.settings.defaultZoom;
		}
		this.zoomLabelEl.setText(`${Math.round(this.zoom * 100)}%`);

		this.pagesHostEl.empty();
		const loading = this.pagesHostEl.createDiv({
			cls: "pnx-loading",
			text: `Loading ${file.name}…`,
		});

		try {
			this.pdfJs = await getPdfJs();
			const ownerDoc = this.getDoc();
			const rawBytes = await this.app.vault.readBinary(file);
			if (token !== this.loadToken) return;

			const inspected = await inspectAndStripEmbeddedPdfNexusAnnotations(rawBytes);
			if (token !== this.loadToken) return;

			const doc = await loadPdfDocument(
				this.app,
				file,
				ownerDoc,
				inspected.strippedBytes ?? rawBytes,
			);
			if (token !== this.loadToken) {
				await doc.destroy();
				return;
			}
			const fp = extractPdfFingerprint(doc);
			this.currentFingerprint = fp;
			if (fp) {
				const bound = await this.store.bindDocumentFingerprint(file.path, fp);
				if (token !== this.loadToken) {
					await doc.destroy();
					return;
				}
				docRecord = bound ?? this.store.getDocument(file.path, fp);
				if (docRecord?.lastZoom) {
					this.zoom = docRecord.lastZoom;
					this.zoomLabelEl.setText(`${Math.round(this.zoom * 100)}%`);
				}
			}
			this.embeddedPdfNexusIds = new Set(
				inspected.embeddedAnnotations.map((ann) => ann.id),
			);
			this.strippedEmbeddedForDisplay = Boolean(inspected.strippedBytes);
			if (inspected.embeddedAnnotations.length > 0) {
				await this.hydrateMissingEmbeddedAnnotations(
					file.path,
					fp,
					doc,
					inspected.embeddedAnnotations,
				);
				if (token !== this.loadToken) {
					await doc.destroy();
					return;
				}
			}
			await reconcileDocumentNoteLinks(this.app, this.store, file.path, fp);
			if (token !== this.loadToken) {
				await doc.destroy();
				return;
			}
			this.pdfDoc = doc;
			this.renderedOwnerDoc = ownerDoc;
			this.totalPages = doc.numPages;
			this.totalPagesEl.setText(`/ ${this.totalPages}`);
			this.pageInputEl.max = String(this.totalPages);

			this.refreshLinkedNotes();
			await this.buildPageSlots();
			this.setupIntersectionObserver();
			this.renderSidebarAnnotations();

			const hasExplicitPage = this.pendingOpenPage !== null;
			const initialPage =
				this.pendingOpenPage ??
				(docRecord?.lastOpenedPage && docRecord.lastOpenedPage <= this.totalPages
					? docRecord.lastOpenedPage
					: 1);
			const initialOffsetRatio = hasExplicitPage
				? 0
				: (docRecord?.lastPageOffsetRatio ?? 0);

			this.currentPage = Math.max(1, Math.min(this.totalPages, initialPage));
			this.pageInputEl.value = String(this.currentPage);
			this.pendingRestore = {
				page: this.currentPage,
				offsetRatio: initialOffsetRatio,
				annotationId: this.pendingAnnotationId,
			};
			this.pendingAnnotationId = null;

			this.getWin().requestAnimationFrame(() => {
				if (token !== this.loadToken) return;
				this.tryApplyPendingRestore();
			});
		} catch (error) {
			this.isRestoringPosition = false;
			this.pendingRestore = null;
			console.error("PDFNexus failed to open PDF:", error);
			loading.setText("Could not open this PDF file.");
			new Notice(`PDFNexus could not open "${file.name}".`);
		}
	}

	private async teardownPdf(): Promise<void> {
		if (this.intersectionObserver) {
			this.intersectionObserver.disconnect();
			this.intersectionObserver = null;
		}
		for (const slot of this.pageSlots) {
			slot.renderToken += 1;
			slot.renderTask?.cancel();
			slot.renderTask = null;
			slot.isRendering = false;
		}
		this.pageSlots = [];
		this.renderedOwnerDoc = null;
		this.currentFingerprint = undefined;
		this.embeddedPdfNexusIds.clear();
		this.strippedEmbeddedForDisplay = false;
		if (this.pdfDoc) {
			const old = this.pdfDoc;
			this.pdfDoc = null;
			try {
				await old.destroy();
			} catch {
				// Ignore PDF.js teardown errors on closed views.
			}
		}
	}

	private async hydrateMissingEmbeddedAnnotations(
		pdfPath: string,
		fingerprint: string | undefined,
		doc: PdfJsDocumentProxy,
		embedded: EmbeddedPdfNexusAnnotation[],
	): Promise<void> {
		const missing = embedded.filter(
			(ann) => !this.store.getAnnotation(pdfPath, ann.id, fingerprint),
		);
		if (missing.length === 0) return;

		for (const ann of missing) {
			let text = "";
			if (
				(ann.kind === "highlight" || ann.kind === "underline") &&
				this.pdfJs &&
				ann.page >= 1 &&
				ann.page <= doc.numPages
			) {
				try {
					const page = await doc.getPage(ann.page);
					text = await extractTextInRects(this.pdfJs, page, ann.rects);
				} catch {
					// Fallback to empty text if extraction fails
				}
			}
			this.store.importEmbeddedAnnotation({
				id: ann.id,
				pdfPath,
				fingerprint,
				page: ann.page,
				kind: ann.kind,
				color: ann.color,
				text,
				comment: ann.comment,
				rects: ann.rects,
				createdAt: ann.createdAt,
				updatedAt: ann.updatedAt,
			});
		}
	}

	private syncDeletedEmbeddedAnnotations(ids: string[]): void {
		const file = this.currentFile;
		if (!file) return;
		const targets = ids.filter((id) => this.embeddedPdfNexusIds.has(id));
		if (targets.length === 0) return;

		const fp = this.currentFingerprint;
		const needsReload = !this.strippedEmbeddedForDisplay;
		for (const id of targets) {
			this.embeddedPdfNexusIds.delete(id);
		}

		this.pdfWriteChain = this.pdfWriteChain.then(async () => {
			try {
				const result = await removeEmbeddedPdfNexusAnnotations(
					this.app,
					file,
					targets,
					fp,
				);
				if (
					result.modified &&
					needsReload &&
					this.currentFile?.path === file.path
				) {
					this.persistCurrentReadingPosition();
					await this.loadPdfFile(file, undefined, undefined, true);
				}
			} catch (error) {
				for (const id of targets) {
					if (this.currentFile?.path === file.path) {
						this.embeddedPdfNexusIds.add(id);
					}
				}
				console.error("PDFNexus failed to remove embedded PDF annotation:", error);
				new Notice(
					"Removed from PDFNexus, but could not remove the embedded annotation from the PDF file.",
				);
			}
		});
	}

	private syncUpdatedEmbeddedAnnotations(annotations: PdfAnnotation[]): void {
		const file = this.currentFile;
		if (!file) return;
		const targets = annotations.filter((ann) => this.embeddedPdfNexusIds.has(ann.id));
		if (targets.length === 0) return;

		const fp = this.currentFingerprint;
		const needsReload = !this.strippedEmbeddedForDisplay;

		this.pdfWriteChain = this.pdfWriteChain.then(async () => {
			try {
				const result = await updateEmbeddedPdfNexusAnnotations(
					this.app,
					file,
					targets,
					fp,
				);
				if (
					result.modified &&
					needsReload &&
					this.currentFile?.path === file.path
				) {
					this.persistCurrentReadingPosition();
					await this.loadPdfFile(file, undefined, undefined, true);
				}
			} catch (error) {
				console.error("PDFNexus failed to update embedded PDF annotation:", error);
				new Notice(
					"Updated in PDFNexus, but could not update the embedded annotation inside the PDF file.",
				);
			}
		});
	}

	private async buildPageSlots(): Promise<void> {
		if (!this.pdfDoc) return;
		this.pagesHostEl.empty();
		this.pageSlots = [];

		const firstPage = await this.pdfDoc.getPage(1);
		const firstViewport = firstPage.getViewport({ scale: 1 });

		const doc = this.getDoc();
		const fragment = doc.createDocumentFragment();
		for (let p = 1; p <= this.totalPages; p++) {
			const wrapperEl = doc.createElement("div");
			wrapperEl.className = "pnx-page";
			wrapperEl.dataset.pageNumber = String(p);
			wrapperEl.style.width = `${Math.round(firstViewport.width * this.zoom)}px`;
			wrapperEl.style.height = `${Math.round(firstViewport.height * this.zoom)}px`;

			const canvasEl = doc.createElement("canvas");
			canvasEl.className = "pnx-page-canvas";
			wrapperEl.appendChild(canvasEl);

			const textLayerEl = doc.createElement("div");
			textLayerEl.className = "pnx-text-layer textLayer";
			wrapperEl.appendChild(textLayerEl);

			const searchLayerEl = doc.createElement("div");
			searchLayerEl.className = "pnx-search-layer";
			wrapperEl.appendChild(searchLayerEl);

			const overlayLayerEl = doc.createElement("div");
			overlayLayerEl.className = "pnx-annotation-layer";
			wrapperEl.appendChild(overlayLayerEl);

			const drawLayerEl = doc.createElement("div");
			drawLayerEl.className = "pnx-draw-layer";
			this.bindAreaDrawEvents(drawLayerEl, p);
			wrapperEl.appendChild(drawLayerEl);

			const pageBadge = doc.createElement("div");
			pageBadge.className = "pnx-page-badge";
			pageBadge.textContent = String(p);
			wrapperEl.appendChild(pageBadge);

			const slot: PageSlot = {
				pageNumber: p,
				wrapperEl,
				canvasEl,
				textLayerEl,
				searchLayerEl,
				overlayLayerEl,
				drawLayerEl,
				baseWidth: firstViewport.width,
				baseHeight: firstViewport.height,
				renderedScale: null,
				renderTask: null,
				renderToken: 0,
				isRendering: false,
			};
			this.pageSlots.push(slot);
			this.renderPageOverlays(slot);
			fragment.appendChild(wrapperEl);
		}
		this.pagesHostEl.appendChild(fragment);
	}

	private setupIntersectionObserver(): void {
		if (this.intersectionObserver) {
			this.intersectionObserver.disconnect();
		}
		this.intersectionObserver = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const pageNum = Number(
						(entry.target as HTMLElement).dataset.pageNumber ?? "0",
					);
					const slot = this.pageSlots[pageNum - 1];
					if (slot) {
						void this.renderPage(slot);
					}
				}
			},
			{
				root: this.scrollerEl,
				rootMargin: "600px 0px",
				threshold: 0.01,
			},
		);

		for (const slot of this.pageSlots) {
			this.intersectionObserver.observe(slot.wrapperEl);
		}
	}

	private async renderPage(slot: PageSlot): Promise<void> {
		if (!this.pdfDoc || !this.pdfJs) return;
		const targetScale = this.zoom;
		if (slot.renderedScale === targetScale && !slot.isRendering) return;
		if (slot.isRendering && slot.renderedScale === targetScale) return;

		// Cancel any stale in-flight render on this slot and claim a fresh token so
		// an older cancelled promise can never clear state for a newer render.
		const myToken = ++slot.renderToken;
		if (slot.renderTask) {
			slot.renderTask.cancel();
			slot.renderTask = null;
		}
		slot.isRendering = true;

		try {
			const page = await this.pdfDoc.getPage(slot.pageNumber);
			if (slot.renderToken !== myToken || this.zoom !== targetScale || !this.pdfDoc) {
				return;
			}

			const baseVp = page.getViewport({ scale: 1 });
			slot.baseWidth = baseVp.width;
			slot.baseHeight = baseVp.height;

			const viewport = page.getViewport({ scale: targetScale });
			const cssWidth = Math.max(1, Math.round(viewport.width));
			const cssHeight = Math.max(1, Math.round(viewport.height));

			// Cap backing store size so Chromium/Electron never silently blanks oversized canvases.
			const rawDpr = this.getWin().devicePixelRatio || 1;
			const maxDimScale = Math.min(8192 / Math.max(viewport.width, 1), 8192 / Math.max(viewport.height, 1));
			const maxAreaScale = Math.sqrt(32_000_000 / Math.max(viewport.width * viewport.height, 1));
			const dpr = Math.max(1, Math.min(rawDpr, maxDimScale, maxAreaScale));

			slot.wrapperEl.style.width = `${cssWidth}px`;
			slot.wrapperEl.style.height = `${cssHeight}px`;

			// Render to an offscreen canvas first and blit atomically once complete so
			// zoomed/re-rendered pages never flash blank white or show partial draws.
			const doc = this.getDoc();
			const bufferCanvas = doc.createElement("canvas");
			bufferCanvas.width = Math.max(1, Math.floor(viewport.width * dpr));
			bufferCanvas.height = Math.max(1, Math.floor(viewport.height * dpr));
			const bufferCtx = bufferCanvas.getContext("2d", { alpha: false });
			if (!bufferCtx) return;

			bufferCtx.fillStyle = "#ffffff";
			bufferCtx.fillRect(0, 0, bufferCanvas.width, bufferCanvas.height);

			const renderTask = page.render({
				canvasContext: bufferCtx,
				viewport,
				transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
			});
			slot.renderTask = renderTask;
			await renderTask.promise;

			if (slot.renderToken !== myToken || this.zoom !== targetScale || !this.pdfDoc) {
				return;
			}

			slot.canvasEl.width = bufferCanvas.width;
			slot.canvasEl.height = bufferCanvas.height;
			slot.canvasEl.style.width = `${cssWidth}px`;
			slot.canvasEl.style.height = `${cssHeight}px`;
			const visibleCtx = slot.canvasEl.getContext("2d", { alpha: false });
			if (visibleCtx) {
				visibleCtx.drawImage(bufferCanvas, 0, 0);
			}

			const textContent = await page.getTextContent();
			if (slot.renderToken !== myToken || this.zoom !== targetScale || !this.pdfDoc) {
				return;
			}

			await renderTextLayerOverlay(this.pdfJs, textContent, slot.textLayerEl, viewport);
			if (slot.renderToken !== myToken || this.zoom !== targetScale || !this.pdfDoc) {
				return;
			}

			slot.renderedScale = targetScale;
			this.renderPageOverlays(slot);
			this.renderSearchHighlightsForPage(slot);
		} catch (err) {
			if (
				err &&
				typeof err === "object" &&
				"name" in err &&
				err.name === "RenderingCancelledException"
			) {
				return;
			}
			console.error(`PDFNexus failed rendering page ${slot.pageNumber}:`, err);
		} finally {
			if (slot.renderToken === myToken) {
				slot.isRendering = false;
				slot.renderTask = null;
			}
		}
	}

	setZoom(nextZoom: number): void {
		const clamped = Math.max(0.4, Math.min(3.5, Math.round(nextZoom * 20) / 20));
		if (Math.abs(clamped - this.zoom) < 0.01) return;

		const anchor = this.captureReadingPosition();
		this.zoom = clamped;
		this.zoomLabelEl.setText(`${Math.round(this.zoom * 100)}%`);
		if (this.currentFile) {
			this.store.setDocumentState(
				this.currentFile.path,
				{ lastZoom: this.zoom },
				this.currentFingerprint,
			);
		}

		for (const slot of this.pageSlots) {
			slot.renderToken += 1;
			slot.renderTask?.cancel();
			slot.renderTask = null;
			slot.isRendering = false;
			slot.renderedScale = null;
			slot.wrapperEl.style.width = `${Math.round(slot.baseWidth * this.zoom)}px`;
			slot.wrapperEl.style.height = `${Math.round(slot.baseHeight * this.zoom)}px`;
		}

		this.scrollToPosition(anchor.page, anchor.offsetRatio, false);
		for (const slot of this.pageSlots) {
			const rect = slot.wrapperEl.getBoundingClientRect();
			const scrollerRect = this.scrollerEl.getBoundingClientRect();
			if (rect.bottom >= scrollerRect.top - 500 && rect.top <= scrollerRect.bottom + 500) {
				void this.renderPage(slot);
			}
		}
	}

	private fitToWidth(): void {
		const first = this.pageSlots[0];
		if (!first) return;
		const available = Math.max(300, this.scrollerEl.clientWidth - 48);
		this.setZoom(available / first.baseWidth);
	}

	private getSlotTop(slot: PageSlot): number {
		const scrollerRect = this.scrollerEl.getBoundingClientRect();
		const slotRect = slot.wrapperEl.getBoundingClientRect();
		return slotRect.top - scrollerRect.top + this.scrollerEl.scrollTop;
	}

	private captureReadingPosition(): { page: number; offsetRatio: number } {
		if (this.pageSlots.length === 0 || this.scrollerEl.clientHeight <= 0) {
			return { page: this.currentPage, offsetRatio: 0 };
		}
		const scrollTop = this.scrollerEl.scrollTop;
		if (scrollTop <= 0) {
			return { page: 1, offsetRatio: 0 };
		}

		let activeSlot = this.pageSlots[0]!;
		let activeTop = this.getSlotTop(activeSlot);
		for (const slot of this.pageSlots) {
			const top = this.getSlotTop(slot);
			if (top <= scrollTop + 24) {
				activeSlot = slot;
				activeTop = top;
			} else {
				break;
			}
		}

		const height = Math.max(1, activeSlot.wrapperEl.offsetHeight);
		const rawRatio = (scrollTop - activeTop) / height;
		const offsetRatio = Math.max(0, Math.min(0.99, Math.round(rawRatio * 10000) / 10000));
		return {
			page: activeSlot.pageNumber,
			offsetRatio,
		};
	}

	private persistCurrentReadingPosition(): void {
		if (
			!this.currentFile ||
			this.pageSlots.length === 0 ||
			this.isRestoringPosition ||
			this.pendingRestore ||
			this.scrollerEl.clientHeight <= 0
		) {
			return;
		}
		const { page, offsetRatio } = this.captureReadingPosition();
		this.currentPage = page;
		this.pageInputEl.value = String(page);
		this.store.setDocumentState(
			this.currentFile.path,
			{ lastOpenedPage: page, lastPageOffsetRatio: offsetRatio },
			this.currentFingerprint,
		);
	}

	private scrollToPosition(
		pageNumber: number,
		offsetRatio: number,
		persist = true,
	): void {
		if (this.totalPages === 0) return;
		const clampedPage = Math.max(1, Math.min(this.totalPages, pageNumber));
		const clampedOffset = Math.max(0, Math.min(0.99, offsetRatio));
		this.currentPage = clampedPage;
		this.pageInputEl.value = String(clampedPage);
		const slot = this.pageSlots[clampedPage - 1];
		if (slot) {
			const slotTop = this.getSlotTop(slot);
			const targetTop =
				clampedOffset > 0
					? Math.max(0, slotTop + clampedOffset * slot.wrapperEl.offsetHeight)
					: clampedPage === 1
						? 0
						: Math.max(0, slotTop - 12);
			this.scrollerEl.scrollTop = targetTop;
			void this.renderPage(slot);
			const nextSlot = this.pageSlots[clampedPage];
			if (nextSlot) {
				void this.renderPage(nextSlot);
			}
		}
		if (persist && this.currentFile) {
			this.store.setDocumentState(
				this.currentFile.path,
				{ lastOpenedPage: clampedPage, lastPageOffsetRatio: clampedOffset },
				this.currentFingerprint,
			);
		}
	}

	private tryApplyPendingRestore(): void {
		const pending = this.pendingRestore;
		if (!pending || this.pageSlots.length === 0) return;
		if (this.scrollerEl.clientHeight <= 0) {
			// Tab is currently hidden/backgrounded; ResizeObserver/active-leaf-change will retry once visible.
			return;
		}
		this.pendingRestore = null;
		this.isRestoringPosition = true;
		this.scrollToPosition(pending.page, pending.offsetRatio, false);
		if (pending.annotationId) {
			this.focusAnnotation(pending.annotationId);
		}
		this.getWin().requestAnimationFrame(() => {
			this.isRestoringPosition = false;
		});
	}

	goToPage(pageNumber: number, persist = true): void {
		this.scrollToPosition(pageNumber, 0, persist);
	}

	focusAnnotation(annotationId: string): void {
		if (!this.currentFile) return;
		const ann = this.store.getAnnotation(
			this.currentFile.path,
			annotationId,
			this.currentFingerprint,
		);
		if (!ann) return;

		this.selectedAnnotationId = ann.id;
		this.pulsedAnnotationId = ann.id;
		this.goToPage(ann.page);

		const slot = this.pageSlots[ann.page - 1];
		if (slot) {
			this.renderPageOverlays(slot);
			const firstRect = ann.rects[0];
			if (firstRect) {
				const targetTop = slot.wrapperEl.offsetTop + firstRect.y * slot.wrapperEl.offsetHeight - 120;
				this.scrollerEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
			}
		}

		this.renderSidebarAnnotations();
		const card = this.sidebarListEl.querySelector(`[data-ann-id="${ann.id}"]`);
		if (card instanceof HTMLElement) {
			card.scrollIntoView({ behavior: "smooth", block: "nearest" });
		}

		window.setTimeout(() => {
			if (this.pulsedAnnotationId === ann.id) {
				this.pulsedAnnotationId = null;
				if (slot) this.renderPageOverlays(slot);
			}
		}, 2400);
	}

	private updateCurrentPageFromScroll(): void {
		if (
			this.pageSlots.length === 0 ||
			this.isRestoringPosition ||
			this.pendingRestore ||
			this.scrollerEl.clientHeight <= 0
		) {
			return;
		}
		const { page, offsetRatio } = this.captureReadingPosition();
		if (page !== this.currentPage) {
			this.currentPage = page;
			this.pageInputEl.value = String(page);
		}
		if (this.currentFile) {
			this.store.setDocumentState(
				this.currentFile.path,
				{ lastOpenedPage: page, lastPageOffsetRatio: offsetRatio },
				this.currentFingerprint,
			);
		}
	}

	private renderPageOverlays(slot: PageSlot): void {
		slot.overlayLayerEl.empty();
		if (!this.currentFile) return;
		const anns = this.store.getAnnotationsForPage(
			this.currentFile.path,
			slot.pageNumber,
			this.currentFingerprint,
		);

		for (const ann of anns) {
			const colorInfo = COLOR_MAP[ann.color];
			const isSelected = ann.id === this.selectedAnnotationId || this.selectedIds.has(ann.id);
			const isPulsed = ann.id === this.pulsedAnnotationId;

			// Render highlight rects inside one isolated opacity group so overlapping
			// line edges composite once with zero dark horizontal seams.
			const rectParent =
				ann.kind === "highlight"
					? slot.overlayLayerEl.createDiv({
							cls: `pnx-ann-group pnx-ann-highlight-group${isSelected ? " is-selected" : ""}${isPulsed ? " is-pulsed" : ""}`,
							attr: { "data-ann-id": ann.id },
						})
					: slot.overlayLayerEl;

			for (let idx = 0; idx < ann.rects.length; idx++) {
				const rect = ann.rects[idx]!;
				const el = rectParent.createDiv({
					cls: `pnx-ann-rect pnx-ann-${ann.kind}`,
					attr: {
						"data-ann-id": ann.id,
						title: ann.comment || ann.text.slice(0, 120) || "Annotation",
					},
				});
				el.style.left = `${rect.x * 100}%`;
				el.style.top = `${rect.y * 100}%`;
				el.style.width = `${rect.w * 100}%`;
				el.style.height = `${rect.h * 100}%`;

				if (ann.kind === "highlight") {
					el.style.backgroundColor = colorInfo.hex;
				} else if (ann.kind === "underline") {
					el.style.borderBottom = `2.5px solid ${colorInfo.borderRgba}`;
					if (isSelected) el.addClass("is-selected");
					if (isPulsed) el.addClass("is-pulsed");
				} else {
					el.style.border = `2px solid ${colorInfo.borderRgba}`;
					el.style.backgroundColor = isSelected ? colorInfo.bgRgba : "rgba(0,0,0,0.02)";
					if (isSelected) el.addClass("is-selected");
					if (isPulsed) el.addClass("is-pulsed");
				}

				if (idx === 0 && ann.noteLinks.length > 0 && ann.kind !== "highlight") {
					const badge = el.createSpan({
						cls: `pnx-ann-linked-dot${isSelected ? " is-visible" : ""}`,
					});
					badge.style.backgroundColor = colorInfo.borderRgba;
				}
			}

			// Render highlight linked-note indicator outside the opacity group so it stays crisp.
			if (ann.kind === "highlight" && ann.noteLinks.length > 0 && ann.rects[0]) {
				const firstRect = ann.rects[0];
				const badge = slot.overlayLayerEl.createSpan({
					cls: `pnx-ann-linked-dot pnx-ann-linked-dot-standalone${isSelected ? " is-visible" : ""}`,
				});
				badge.style.left = `calc(${(firstRect.x + firstRect.w) * 100}% - 3px)`;
				badge.style.top = `calc(${firstRect.y * 100}% - 3px)`;
				badge.style.backgroundColor = colorInfo.borderRgba;
			}
		}
	}

	private refreshAllOverlays(): void {
		for (const slot of this.pageSlots) {
			this.renderPageOverlays(slot);
		}
	}

	private hitTestAnnotationAtPoint(
		clientX: number,
		clientY: number,
		pageEl?: HTMLElement | null,
	): { ann: PdfAnnotation; anchorRect: DOMRect } | null {
		if (!this.currentFile) return null;
		let targetPageEl = pageEl ?? null;
		if (!targetPageEl) {
			for (const slot of this.pageSlots) {
				const b = slot.wrapperEl.getBoundingClientRect();
				if (
					clientX >= b.left &&
					clientX <= b.right &&
					clientY >= b.top &&
					clientY <= b.bottom
				) {
					targetPageEl = slot.wrapperEl;
					break;
				}
			}
		}
		if (!targetPageEl) return null;
		const pageNumber = Number(targetPageEl.dataset.pageNumber ?? "0");
		if (!pageNumber) return null;
		const bounds = targetPageEl.getBoundingClientRect();
		if (bounds.width <= 0 || bounds.height <= 0) return null;

		const nx = (clientX - bounds.left) / bounds.width;
		const ny = (clientY - bounds.top) / bounds.height;
		if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;

		const anns = this.store.getAnnotationsForPage(
			this.currentFile.path,
			pageNumber,
			this.currentFingerprint,
		);
		if (anns.length === 0) return null;

		const underlinePadY = Math.min(0.008, 4 / bounds.height);
		let best: {
			ann: PdfAnnotation;
			rect: NormalizedRect;
			priority: number;
			area: number;
		} | null = null;

		for (const ann of anns) {
			const padY = ann.kind === "underline" ? underlinePadY : 0;
			const priority = ann.kind === "area" ? 1 : 0;
			for (const rect of ann.rects) {
				if (
					nx >= rect.x &&
					nx <= rect.x + rect.w &&
					ny >= rect.y - padY &&
					ny <= rect.y + rect.h + padY
				) {
					const area = rect.w * rect.h;
					if (
						!best ||
						priority < best.priority ||
						(priority === best.priority && area <= best.area)
					) {
						best = { ann, rect, priority, area };
					}
				}
			}
		}

		if (!best) return null;
		return {
			ann: best.ann,
			anchorRect: new DOMRect(
				bounds.left + best.rect.x * bounds.width,
				bounds.top + best.rect.y * bounds.height,
				best.rect.w * bounds.width,
				best.rect.h * bounds.height,
			),
		};
	}

	private handlePageAnnotationClick(evt: MouseEvent): void {
		const down = this.pagePointerDown;
		this.pagePointerDown = null;
		const suppressed = this.suppressNextAnnotationClick;
		this.suppressNextAnnotationClick = false;

		if (
			suppressed ||
			this.dragState ||
			this.activeTool === "area" ||
			evt.button !== 0 ||
			evt.detail !== 1
		) {
			return;
		}

		if (down && Math.hypot(evt.clientX - down.x, evt.clientY - down.y) > 4) {
			return;
		}

		const selection = this.getWin().getSelection();
		if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
			return;
		}

		const target = evt.target as Element | null;
		const pageEl = target?.closest<HTMLElement>(".pnx-page") ?? null;
		if (!pageEl) return;

		const hit = this.hitTestAnnotationAtPoint(evt.clientX, evt.clientY, pageEl);
		if (!hit) {
			if (this.selectedAnnotationId) {
				this.selectedAnnotationId = null;
				this.refreshAllOverlays();
				this.renderSidebarAnnotations();
			}
			return;
		}

		if (evt.metaKey || evt.ctrlKey) {
			this.toggleMultiSelect(hit.ann.id, false);
			return;
		}

		if (down?.popoverAnnId === hit.ann.id) {
			return;
		}

		this.selectedAnnotationId = hit.ann.id;
		this.refreshAllOverlays();
		this.renderSidebarAnnotations();
		this.showAnnotationPopover(hit.ann, hit.anchorRect, evt.clientX);
	}

	private handleTextSelection(evt: MouseEvent): void {
		if (!this.currentFile) return;
		const win = this.getWin();
		const selection = win.getSelection();
		if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
			this.hideSelectionToolbar();
			return;
		}
		const selectedText = selection.toString().replace(/\s+/g, " ").trim();
		if (!selectedText) {
			this.hideSelectionToolbar();
			return;
		}

		const range = selection.getRangeAt(0);
		const commonEl =
			range.commonAncestorContainer.nodeType === 1
				? (range.commonAncestorContainer as Element)
				: range.commonAncestorContainer.parentElement;
		const pageEl = commonEl?.closest(".pnx-page") as HTMLElement | null;
		if (!pageEl) return;

		const pageNumber = Number(pageEl.dataset.pageNumber ?? "0");
		if (!pageNumber) return;

		const pageBounds = pageEl.getBoundingClientRect();
		if (pageBounds.width <= 0 || pageBounds.height <= 0) return;

		const clientRects = Array.from(range.getClientRects()).filter(
			(r) =>
				r.width > 1 &&
				r.height > 1 &&
				r.width < pageBounds.width * 0.98 &&
				r.height < pageBounds.height * 0.3,
		);
		const normalized: NormalizedRect[] = clientRects.map((r) => ({
			x: Math.max(0, Math.min(1, (r.left - pageBounds.left) / pageBounds.width)),
			y: Math.max(0, Math.min(1, (r.top - pageBounds.top) / pageBounds.height)),
			w: Math.max(0.002, Math.min(1, r.width / pageBounds.width)),
			h: Math.max(0.004, Math.min(1, r.height / pageBounds.height)),
		}));
		const merged = mergeLineRects(normalized);
		if (merged.length === 0) return;

		if (this.activeTool === "highlight" || this.activeTool === "underline") {
			this.suppressNextAnnotationClick = true;
			selection.removeAllRanges();
			void this.createTextAnnotation(
				pageNumber,
				this.activeTool,
				this.activeColor,
				selectedText,
				merged,
				false,
			);
			return;
		}

		this.suppressNextAnnotationClick = true;
		const selectionBounds = range.getBoundingClientRect();
		this.showSelectionToolbar(
			selectionBounds.width > 0 ? selectionBounds : new DOMRect(evt.clientX, evt.clientY, 0, 0),
			pageNumber,
			selectedText,
			merged,
		);
	}

	private showSelectionToolbar(
		selectionBounds: DOMRect,
		pageNumber: number,
		text: string,
		rects: NormalizedRect[],
	): void {
		this.hideSelectionToolbar();
		const doc = this.getDoc();
		const win = this.getWin();
		const bar = doc.body.createDiv({ cls: "pnx-selection-bar" });
		const estimatedWidth = 280;
		const centerX = selectionBounds.left + selectionBounds.width / 2;
		const left = Math.max(12, Math.min(win.innerWidth - estimatedWidth - 12, centerX - estimatedWidth / 2));
		const aboveTop = selectionBounds.top - 46;
		const top = aboveTop >= 12 ? aboveTop : Math.min(win.innerHeight - 52, selectionBounds.bottom + 8);
		bar.style.left = `${left}px`;
		bar.style.top = `${top}px`;

		for (const opt of HIGHLIGHT_COLORS) {
			const dot = bar.createEl("button", {
				cls: "pnx-color-dot",
				attr: { type: "button", title: `Highlight (${opt.label})` },
			});
			dot.style.backgroundColor = opt.hex;
			dot.addEventListener("mousedown", (e) => e.preventDefault());
			dot.addEventListener("click", () => {
				win.getSelection()?.removeAllRanges();
				this.hideSelectionToolbar();
				void this.createTextAnnotation(pageNumber, "highlight", opt.key, text, rects, false);
			});
		}

		bar.createDiv({ cls: "pnx-sep" });

		const ulBtn = this.makeIconButton(bar, "underline", "Underline", () => {
			win.getSelection()?.removeAllRanges();
			this.hideSelectionToolbar();
			void this.createTextAnnotation(pageNumber, "underline", this.activeColor, text, rects, false);
		});
		ulBtn.addEventListener("mousedown", (e) => e.preventDefault());

		const commentBtn = this.makeIconButton(bar, "message-square-plus", "Highlight with comment", () => {
			win.getSelection()?.removeAllRanges();
			this.hideSelectionToolbar();
			void this.createTextAnnotation(pageNumber, "highlight", this.activeColor, text, rects, true);
		});
		commentBtn.addEventListener("mousedown", (e) => e.preventDefault());

		const copyBtn = this.makeIconButton(bar, "copy", "Copy text", () => {
			void win.navigator.clipboard.writeText(text);
			new Notice("Copied selected text.");
			this.hideSelectionToolbar();
		});
		copyBtn.addEventListener("mousedown", (e) => e.preventDefault());

		const onOutsideMouseDown = (evt: MouseEvent) => {
			const target = evt.target as Node | null;
			if (!target || !bar.contains(target)) {
				this.hideSelectionToolbar();
			}
		};
		doc.addEventListener("mousedown", onOutsideMouseDown);
		this.selectionToolbarCleanup = () => {
			doc.removeEventListener("mousedown", onOutsideMouseDown);
		};
		this.selectionToolbarEl = bar;
	}

	private hideSelectionToolbar(): void {
		this.selectionToolbarCleanup?.();
		this.selectionToolbarCleanup = null;
		if (this.selectionToolbarEl) {
			this.selectionToolbarEl.remove();
			this.selectionToolbarEl = null;
		}
	}

	private bindAreaDrawEvents(drawLayerEl: HTMLElement, pageNumber: number): void {
		drawLayerEl.addEventListener("mousedown", (evt) => {
			if (this.activeTool !== "area" || evt.button !== 0 || !this.currentFile) return;
			evt.preventDefault();
			evt.stopPropagation();

			const bounds = drawLayerEl.getBoundingClientRect();
			const startX = (evt.clientX - bounds.left) / bounds.width;
			const startY = (evt.clientY - bounds.top) / bounds.height;

			const rectEl = drawLayerEl.createDiv({ cls: "pnx-draw-rect" });
			this.dragState = {
				pageNumber,
				drawLayerEl,
				startX,
				startY,
				rectEl,
				currentRect: null,
			};

			const onMove = (moveEvt: MouseEvent) => {
				if (!this.dragState) return;
				const b = drawLayerEl.getBoundingClientRect();
				const curX = Math.max(0, Math.min(1, (moveEvt.clientX - b.left) / b.width));
				const curY = Math.max(0, Math.min(1, (moveEvt.clientY - b.top) / b.height));
				const x = Math.min(this.dragState.startX, curX);
				const y = Math.min(this.dragState.startY, curY);
				const w = Math.abs(curX - this.dragState.startX);
				const h = Math.abs(curY - this.dragState.startY);
				this.dragState.currentRect = { x, y, w, h };
				rectEl.style.left = `${x * 100}%`;
				rectEl.style.top = `${y * 100}%`;
				rectEl.style.width = `${w * 100}%`;
				rectEl.style.height = `${h * 100}%`;
			};

			const onUp = () => {
				const win = this.getWin();
				win.removeEventListener("mousemove", onMove);
				win.removeEventListener("mouseup", onUp);
				const finished = this.dragState;
				this.dragState = null;
				rectEl.remove();

				if (
					finished?.currentRect &&
					finished.currentRect.w > 0.015 &&
					finished.currentRect.h > 0.015
				) {
					void this.createAreaAnnotation(finished.pageNumber, finished.currentRect);
				}
			};

			const win = this.getWin();
			win.addEventListener("mousemove", onMove);
			win.addEventListener("mouseup", onUp);
		});
	}

	private async createTextAnnotation(
		page: number,
		kind: AnnotationKind,
		color: HighlightColorKey,
		text: string,
		rects: NormalizedRect[],
		promptComment: boolean,
	): Promise<void> {
		if (!this.currentFile) return;

		if (promptComment) {
			const targetNote = this.getActiveLinkedNote();
			new AnnotationCommentModal(
				this.app,
				"Add annotation comment",
				text,
				"",
				color,
				Boolean(targetNote),
				false,
				(result) => {
					if (!this.currentFile) return;
					const ann = this.store.addAnnotation({
						pdfPath: this.currentFile.path,
						fingerprint: this.currentFingerprint,
						page,
						kind,
						color: result.color,
						text,
						comment: result.comment,
						rects,
					});
					this.selectedAnnotationId = ann.id;
					const activeNote = this.getActiveLinkedNote();
					if (result.syncNow && activeNote) {
						void this.syncAnnotation(ann, false);
					} else if (this.store.settings.autoSyncNewAnnotations && activeNote) {
						void this.syncAnnotation(ann, true);
					} else {
						new Notice("Annotation saved in PDFNexus.");
					}
				},
			).open();
			return;
		}

		const ann = this.store.addAnnotation({
			pdfPath: this.currentFile.path,
			fingerprint: this.currentFingerprint,
			page,
			kind,
			color,
			text,
			rects,
		});
		this.selectedAnnotationId = ann.id;
		if (this.store.settings.autoSyncNewAnnotations && this.getActiveLinkedNote()) {
			await this.syncAnnotation(ann, true);
		} else {
			new Notice("Annotation saved in PDFNexus.");
		}
	}

	private async createAreaAnnotation(pageNumber: number, rect: NormalizedRect): Promise<void> {
		if (!this.currentFile || !this.pdfDoc) return;

		let createdId: string | null = null;
		try {
			new Notice("Capturing image excerpt…");
			const page = await this.pdfDoc.getPage(pageNumber);
			const pngData = await renderAreaSnapshotToPng(page, rect, 2.5);
			const tempAnn = this.store.addAnnotation({
				pdfPath: this.currentFile.path,
				fingerprint: this.currentFingerprint,
				page: pageNumber,
				kind: "area",
				color: this.activeColor,
				text: "",
				comment: "",
				rects: [rect],
			});
			createdId = tempAnn.id;
			const activeNote = this.getActiveLinkedNote();
			const imgFile = await saveAnnotationImage(
				this.app,
				this.currentFile,
				pageNumber,
				tempAnn.id,
				pngData,
				this.store.settings,
				activeNote,
			);
			this.store.setAnnotationImagePath(
				this.currentFile.path,
				tempAnn.id,
				imgFile.path,
				this.currentFingerprint,
			);
			this.selectedAnnotationId = tempAnn.id;
			this.renderSidebarAnnotations();
			this.refreshAllOverlays();

			if (this.store.settings.autoSyncNewAnnotations && activeNote) {
				await this.syncAnnotation(tempAnn, true);
			} else {
				new Notice(`Image excerpt saved (${imgFile.name}).`);
			}
		} catch (error) {
			if (createdId && this.currentFile) {
				this.store.deleteAnnotation(
					this.currentFile.path,
					createdId,
					this.currentFingerprint,
				);
			}
			console.error("PDFNexus failed to capture area:", error);
			new Notice("Failed to capture PDF image excerpt.");
		}
	}

	private showAnnotationPopover(
		ann: PdfAnnotation,
		anchorRect: DOMRect,
		clickX?: number,
	): void {
		this.hidePopover();
		const doc = this.getDoc();
		const win = this.getWin();
		const pop = doc.body.createDiv({ cls: "pnx-popover" });
		pop.style.visibility = "hidden";

		const header = pop.createDiv({ cls: "pnx-popover-header" });
		header.createSpan({
			cls: "pnx-popover-title",
			text: `${ann.kind === "area" ? "Image excerpt" : ann.kind === "underline" ? "Underline" : "Highlight"} · p.${ann.page}`,
		});
		const targetNote = this.getActiveLinkedNote();
		const targetLink = targetNote
			? ann.noteLinks.find((l) => l.notePath === targetNote.path)
			: undefined;
		const primaryLink = targetLink ?? this.getPreferredNoteLink(ann);
		const isSyncedToTarget = targetNote
			? Boolean(targetLink)
			: ann.noteLinks.length > 0;
		const badgeEl = header.createSpan({
			cls: `pnx-status-badge ${isSyncedToTarget ? "is-synced" : "is-unsynced"}`,
			text: isSyncedToTarget ? "Synced" : "Unsynced",
		});
		if (ann.noteLinks.length > 0) {
			badgeEl.setAttr(
				"title",
				`Synced to: ${ann.noteLinks.map((l) => l.notePath).join(", ")}`,
			);
		}

		const commentText = ann.comment.trim();
		if (commentText) {
			const commentEl = pop.createDiv({ cls: "pnx-popover-comment" });
			commentEl.setText(commentText);
		}

		const colorRow = pop.createDiv({ cls: "pnx-popover-colors" });
		for (const opt of HIGHLIGHT_COLORS) {
			const dot = colorRow.createEl("button", {
				cls: `pnx-color-dot${opt.key === ann.color ? " is-active" : ""}`,
				attr: { type: "button", title: opt.label },
			});
			dot.style.backgroundColor = opt.hex;
			dot.addEventListener("click", () => {
				if (!this.currentFile) return;
				const updated = this.store.updateAnnotation(
					this.currentFile.path,
					ann.id,
					{ color: opt.key },
					this.currentFingerprint,
				);
				if (updated) {
					this.syncUpdatedEmbeddedAnnotations([updated]);
				}
				this.hidePopover();
			});
		}

		const actions = pop.createDiv({ cls: "pnx-popover-actions" });
		this.makeActionBtn(actions, "pencil", "Comment", () => {
			this.hidePopover();
			this.openEditCommentModal(ann);
		});

		if (primaryLink) {
			this.makeActionBtn(actions, "arrow-up-right", "Jump to note", () => {
				this.hidePopover();
				void openNoteAtAnnotation(
					this.app,
					primaryLink.notePath,
					primaryLink.blockId,
					this.currentFile?.path ?? "",
					this.store.settings.openLinkedNoteInSplit,
				);
			});
		}

		if (targetNote && targetLink) {
			this.makeActionBtn(actions, "refresh-cw", "Update note", () => {
				this.hidePopover();
				void this.syncAnnotation(ann, false);
			});
		} else if (targetNote) {
			this.makeActionBtn(actions, "file-plus", `Add to ${targetNote.basename}`, () => {
				this.hidePopover();
				void this.syncAnnotation(ann, false);
			});
		} else {
			this.makeActionBtn(actions, "file-plus", "Add to note…", () => {
				this.hidePopover();
				this.openChooseNoteAndSyncModal([ann]);
			});
		}

		this.makeActionBtn(actions, "folder-input", "Choose note…", () => {
			this.hidePopover();
			this.openChooseNoteAndSyncModal([ann]);
		});

		this.makeActionBtn(actions, "link", "Copy link", () => {
			if (!this.currentFile) return;
			const link = buildPdfDeepLink(
				this.app,
				this.currentFile.path,
				ann.page,
				ann.id,
				this.currentFingerprint,
			);
			void navigator.clipboard.writeText(`[p.${ann.page}](${link})`);
			new Notice("Copied PDFNexus jump link.");
			this.hidePopover();
		});

		this.makeActionBtn(actions, "trash-2", "Delete", () => {
			if (!this.currentFile) return;
			this.hidePopover();
			this.store.deleteAnnotation(
				this.currentFile.path,
				ann.id,
				this.currentFingerprint,
			);
			this.syncDeletedEmbeddedAnnotations([ann.id]);
			this.selectedAnnotationId = null;
			new Notice("Annotation removed from PDFNexus.");
		});

		const popRect = pop.getBoundingClientRect();
		const popWidth = popRect.width || 300;
		const popHeight = popRect.height || 140;
		const preferredLeft =
			typeof clickX === "number" ? clickX - popWidth / 2 : anchorRect.left;
		const left = Math.max(
			12,
			Math.min(win.innerWidth - popWidth - 12, preferredLeft),
		);
		const belowTop = anchorRect.bottom + 8;
		const aboveTop = anchorRect.top - popHeight - 8;
		const top =
			belowTop + popHeight <= win.innerHeight - 12
				? belowTop
				: aboveTop >= 12
					? aboveTop
					: Math.max(12, win.innerHeight - popHeight - 12);

		pop.style.left = `${left}px`;
		pop.style.top = `${top}px`;
		pop.style.visibility = "visible";

		const onOutsideMouseDown = (evt: MouseEvent) => {
			const target = evt.target as Element | null;
			if (!target || !pop.contains(target)) {
				this.hidePopover();
			}
		};
		doc.addEventListener("mousedown", onOutsideMouseDown);
		this.popoverCleanup = () => {
			doc.removeEventListener("mousedown", onOutsideMouseDown);
		};
		this.popoverEl = pop;
		this.popoverAnnotationId = ann.id;
	}

	private makeActionBtn(
		parent: HTMLElement,
		icon: string,
		label: string,
		onClick: () => void,
	): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls: "pnx-pop-btn",
			attr: { type: "button", title: label },
		});
		const iconSpan = btn.createSpan({ cls: "pnx-pop-icon" });
		setIcon(iconSpan, icon);
		btn.createSpan({ text: label });
		btn.addEventListener("click", onClick);
		return btn;
	}

	private hidePopover(): void {
		this.popoverCleanup?.();
		this.popoverCleanup = null;
		this.popoverAnnotationId = null;
		if (this.popoverEl) {
			this.popoverEl.remove();
			this.popoverEl = null;
		}
	}

	private openEditCommentModal(ann: PdfAnnotation): void {
		if (!this.currentFile) return;
		const targetNote = this.getActiveLinkedNote();
		const existingLink = targetNote
			? ann.noteLinks.find((l) => l.notePath === targetNote.path)
			: undefined;

		new AnnotationCommentModal(
			this.app,
			"Edit annotation",
			ann.text,
			ann.comment,
			ann.color,
			Boolean(targetNote),
			Boolean(existingLink),
			(result) => {
				if (!this.currentFile) return;
				const updated = this.store.updateAnnotation(
					this.currentFile.path,
					ann.id,
					{
						comment: result.comment,
						color: result.color,
					},
					this.currentFingerprint,
				);
				if (updated) {
					this.syncUpdatedEmbeddedAnnotations([updated]);
					if (result.syncNow) {
						void this.syncAnnotation(updated, false);
					}
				}
			},
		).open();
	}

	private refreshLinkedNotes(): void {
		if (!this.currentFile) {
			this.linkedNotes = [];
			this.activeNotePath = null;
			this.refreshLinkedNotesUi();
			return;
		}
		this.linkedNotes = findLinkedNotes(
			this.app,
			this.currentFile,
			this.store.settings.sourceProperty,
		);

		const savedNote = this.store.getDocument(
			this.currentFile.path,
			this.currentFingerprint,
		)?.lastNotePath;
		if (this.activeNotePath && this.linkedNotes.some((n) => n.path === this.activeNotePath)) {
			// Keep current selection.
		} else if (savedNote && this.linkedNotes.some((n) => n.path === savedNote)) {
			this.activeNotePath = savedNote;
		} else {
			this.activeNotePath = this.linkedNotes[0]?.path ?? null;
		}

		this.refreshLinkedNotesUi();
		this.renderSidebarAnnotations();
	}

	private getActiveLinkedNote(): TFile | null {
		if (!this.activeNotePath) return null;
		const found = this.linkedNotes.find((n) => n.path === this.activeNotePath);
		if (found) return found;
		const file = this.app.vault.getAbstractFileByPath(normalizePath(this.activeNotePath));
		return file instanceof TFile ? file : null;
	}

	private getPreferredNoteLink(ann: PdfAnnotation) {
		if (this.activeNotePath) {
			const exact = ann.noteLinks.find((l) => l.notePath === this.activeNotePath);
			if (exact) return exact;
		}
		return ann.noteLinks[0];
	}

	private refreshLinkedNotesUi(): void {
		if (!this.linkedNotesEl) return;
		this.linkedNotesEl.empty();

		const header = this.linkedNotesEl.createDiv({ cls: "pnx-section-header" });
		header.createSpan({ cls: "pnx-section-title", text: "Linked notes" });

		const headerActions = header.createDiv({ cls: "pnx-section-actions" });
		this.makeIconButton(headerActions, "file-plus", "Create new linked note", () => {
			this.openCreateNoteModal();
		});
		this.makeIconButton(headerActions, "link-2", "Link existing note", () => {
			this.openLinkExistingNoteModal();
		});

		if (!this.currentFile) {
			this.linkedNotesEl.createDiv({
				cls: "pnx-muted-note",
				text: "Open a PDF to manage linked notes.",
			});
			this.syncBarEl.empty();
			return;
		}

		if (this.linkedNotes.length === 0) {
			const emptyBox = this.linkedNotesEl.createDiv({ cls: "pnx-no-note-box" });
			emptyBox.createEl("div", {
				cls: "pnx-muted-note",
				text: `No note has ${this.store.settings.sourceProperty} linking to this PDF yet.`,
			});
			const createBtn = emptyBox.createEl("button", {
				text: "Create linked note",
				cls: "mod-cta pnx-full-btn",
			});
			createBtn.addEventListener("click", () => this.openCreateNoteModal());
		} else {
			for (const note of this.linkedNotes) {
				const isActive = note.path === this.activeNotePath;
				const row = this.linkedNotesEl.createDiv({
					cls: `pnx-note-row${isActive ? " is-active" : ""}`,
					attr: {
						role: "radio",
						"aria-checked": String(isActive),
						"aria-label": `Select ${note.basename} as sync target`,
					},
				});
				const radio = row.createSpan({
					cls: `pnx-note-radio${isActive ? " is-active" : ""}`,
				});
				radio.createSpan({ cls: "pnx-note-radio-dot" });

				const nameEl = row.createSpan({ cls: "pnx-note-name", text: note.basename });
				nameEl.setAttr("title", note.path);

				row.addEventListener("click", () => {
					this.activeNotePath = note.path;
					if (this.currentFile) {
						this.store.setDocumentState(
							this.currentFile.path,
							{
								lastNotePath: note.path,
							},
							this.currentFingerprint,
						);
					}
					this.refreshLinkedNotesUi();
					this.renderSidebarAnnotations();
				});

				this.makeIconButton(row, "external-link", `Open ${note.basename}`, () => {
					void openLinkedNote(this.app, note, this.store.settings.openLinkedNoteInSplit);
				});
			}
		}

		// Render sync bar
		this.syncBarEl.empty();
		const targetNote = this.getActiveLinkedNote();
		const unsynced = this.store.getUnsyncedAnnotations(
			this.currentFile.path,
			targetNote?.path,
			this.currentFingerprint,
		);
		const total = this.store.getAnnotations(
			this.currentFile.path,
			this.currentFingerprint,
		).length;

		this.syncBarEl.createSpan({
			cls: "pnx-sync-summary",
			text: `${total} annotations · ${unsynced.length} unsynced`,
		});
	}

	openExportPdfModal(): void {
		if (!this.currentFile) {
			new Notice("Open a PDF file first.");
			return;
		}
		const pdf = this.currentFile;
		const annotations = this.store.getAnnotations(pdf.path, this.currentFingerprint);
		if (annotations.length === 0) {
			new Notice("No PDFNexus annotations to export for this PDF.");
			return;
		}

		const counts = {
			total: annotations.length,
			highlights: annotations.filter((a) => a.kind === "highlight").length,
			underlines: annotations.filter((a) => a.kind === "underline").length,
			areas: annotations.filter((a) => a.kind === "area").length,
		};

		new ExportPdfAnnotationsModal(this.app, pdf.basename, counts, (result) => {
			void (async () => {
				try {
					new Notice("Writing annotations to PDF…");
					await this.pdfWriteChain;
					const exported = await exportAnnotationsToVaultPdf(
						this.app,
						pdf,
						annotations,
						{
							mode: result.mode,
							copyBaseName: result.copyBaseName,
							includeComments: result.includeComments,
							includeAreas: result.includeAreas,
							preserveFingerprint: this.currentFingerprint,
						},
					);
					const skippedSuffix =
						exported.skippedCount > 0
							? ` (${exported.skippedCount} skipped)`
							: "";
					new Notice(
						`Exported ${exported.exportedCount} annotation(s) to "${exported.file.name}"${skippedSuffix}.`,
					);
					if (result.mode === "overwrite" && this.currentFile?.path === pdf.path) {
						this.persistCurrentReadingPosition();
						await this.loadPdfFile(pdf, undefined, undefined, true);
					}
					if (result.openInNativeAfterExport) {
						await this.openInNativePdf(exported.file, this.currentPage);
					}
				} catch (error) {
					console.error("PDFNexus failed to export annotations to PDF:", error);
					new Notice(
						"Failed to write annotations to PDF (the PDF may be encrypted or read-only).",
					);
				}
			})();
		}).open();
	}

	openCreateNoteModal(): void {
		if (!this.currentFile) {
			new Notice("Open a PDF file first.");
			return;
		}
		const pdf = this.currentFile;
		const defaultFolder = this.store.settings.noteFolder || pdf.parent?.path || "";
		new CreateLinkedNoteModal(
			this.app,
			pdf.basename,
			defaultFolder,
			this.store.settings.sourceProperty,
			pdf.path,
			(result) => {
				void (async () => {
					const note = await createLinkedNote(
						this.app,
						pdf,
						result.title,
						result.folder,
						this.store.settings,
					);
					this.activeNotePath = note.path;
					this.store.setDocumentState(
						pdf.path,
						{ lastNotePath: note.path },
						this.currentFingerprint,
					);
					this.refreshLinkedNotes();
					new Notice(`Created linked note "${note.basename}".`);
					if (result.openAfterCreate) {
						await openLinkedNote(
							this.app,
							note,
							this.store.settings.openLinkedNoteInSplit,
						);
					}
				})();
			},
		).open();
	}

	openLinkExistingNoteModal(): void {
		if (!this.currentFile) {
			new Notice("Open a PDF file first.");
			return;
		}
		const pdf = this.currentFile;
		new LinkExistingNoteModal(this.app, (note) => {
			void (async () => {
				await linkNoteToPdfFrontmatter(
					this.app,
					note,
					pdf,
					this.store.settings.sourceProperty,
				);
				this.activeNotePath = note.path;
				this.store.setDocumentState(
					pdf.path,
					{ lastNotePath: note.path },
					this.currentFingerprint,
				);
				this.refreshLinkedNotes();
				new Notice(`Linked "${note.basename}" to this PDF.`);
			})();
		}).open();
	}

	openChooseNoteAndSyncModal(annotations: PdfAnnotation[]): void {
		if (!this.currentFile) {
			new Notice("Open a PDF file first.");
			return;
		}
		if (annotations.length === 0) {
			new Notice("No annotations to sync.");
			return;
		}
		new LinkExistingNoteModal(this.app, (note) => {
			void this.syncAnnotationsToChosenNote(annotations, note);
		}).open();
	}

	private async syncAnnotationsToChosenNote(
		annotations: PdfAnnotation[],
		note: TFile,
	): Promise<void> {
		if (!this.currentFile) return;
		const pdf = this.currentFile;
		try {
			await linkNoteToPdfFrontmatter(
				this.app,
				note,
				pdf,
				this.store.settings.sourceProperty,
			);
		} catch (error) {
			console.error("PDFNexus frontmatter link error:", error);
			new Notice(`Failed to update frontmatter in "${note.basename}".`);
			return;
		}

		let syncedCount = 0;
		for (const ann of annotations) {
			try {
				const existing = ann.noteLinks.find((l) => l.notePath === note.path);
				const blockId = await syncAnnotationToNote(
					this.app,
					pdf,
					note,
					ann,
					this.store.settings,
					existing?.blockId,
					this.currentFingerprint,
				);
				this.store.recordNoteLink(
					pdf.path,
					ann.id,
					note.path,
					blockId,
					this.currentFingerprint,
				);
				syncedCount += 1;
			} catch (error) {
				console.error("PDFNexus sync error:", error);
			}
		}

		this.activeNotePath = note.path;
		this.store.setDocumentState(
			pdf.path,
			{ lastNotePath: note.path },
			this.currentFingerprint,
		);
		this.refreshLinkedNotes();
		new Notice(`Synced ${syncedCount} annotation(s) to "${note.basename}".`);
	}

	private async syncAnnotation(ann: PdfAnnotation, silent: boolean): Promise<boolean> {
		if (!this.currentFile) return false;
		const note = this.getActiveLinkedNote();
		if (!note) {
			if (!silent) {
				new Notice("Create or link a note first to save annotations.");
				this.openCreateNoteModal();
			}
			return false;
		}

		try {
			const existing = ann.noteLinks.find((l) => l.notePath === note.path);
			const blockId = await syncAnnotationToNote(
				this.app,
				this.currentFile,
				note,
				ann,
				this.store.settings,
				existing?.blockId,
				this.currentFingerprint,
			);
			this.store.recordNoteLink(
				this.currentFile.path,
				ann.id,
				note.path,
				blockId,
				this.currentFingerprint,
			);
			if (!silent) {
				new Notice(
					existing
						? `Updated annotation in "${note.basename}".`
						: `Added annotation to "${note.basename}".`,
				);
			}
			return true;
		} catch (error) {
			console.error("PDFNexus sync error:", error);
			new Notice("Failed to write annotation to linked note.");
			return false;
		}
	}

	private getSelectedAnnotations(): PdfAnnotation[] {
		if (!this.currentFile || this.selectedIds.size === 0) return [];
		return this.store
			.getAnnotations(this.currentFile.path, this.currentFingerprint)
			.filter((ann) => this.selectedIds.has(ann.id));
	}

	private pruneMultiSelection(): void {
		if (!this.currentFile || this.selectedIds.size === 0) return;
		const existingIds = new Set(
			this.store
				.getAnnotations(this.currentFile.path, this.currentFingerprint)
				.map((a) => a.id),
		);
		for (const id of Array.from(this.selectedIds)) {
			if (!existingIds.has(id)) {
				this.selectedIds.delete(id);
			}
		}
		if (this.lastSelectedAnchorId && !existingIds.has(this.lastSelectedAnchorId)) {
			this.lastSelectedAnchorId = null;
		}
	}

	private toggleMultiSelect(annotationId: string, shiftKey: boolean): void {
		if (!this.multiSelectMode) {
			this.multiSelectMode = true;
			this.renderFilterRow();
		}
		if (shiftKey && this.lastSelectedAnchorId && this.visibleAnnotationIds.length > 0) {
			const startIdx = this.visibleAnnotationIds.indexOf(this.lastSelectedAnchorId);
			const endIdx = this.visibleAnnotationIds.indexOf(annotationId);
			if (startIdx !== -1 && endIdx !== -1) {
				const from = Math.min(startIdx, endIdx);
				const to = Math.max(startIdx, endIdx);
				for (let i = from; i <= to; i++) {
					const id = this.visibleAnnotationIds[i];
					if (id) this.selectedIds.add(id);
				}
				this.lastSelectedAnchorId = annotationId;
				this.refreshAllOverlays();
				this.renderSidebarAnnotations();
				return;
			}
		}

		if (this.selectedIds.has(annotationId)) {
			this.selectedIds.delete(annotationId);
		} else {
			this.selectedIds.add(annotationId);
		}
		this.lastSelectedAnchorId = annotationId;
		this.refreshAllOverlays();
		this.renderSidebarAnnotations();
	}

	private selectAllVisible(): void {
		for (const id of this.visibleAnnotationIds) {
			this.selectedIds.add(id);
		}
		this.refreshAllOverlays();
		this.renderSidebarAnnotations();
	}

	private clearMultiSelection(): void {
		this.selectedIds.clear();
		this.lastSelectedAnchorId = null;
		this.refreshAllOverlays();
		this.renderSidebarAnnotations();
	}

	private exitMultiSelectMode(): void {
		this.multiSelectMode = false;
		this.selectedIds.clear();
		this.lastSelectedAnchorId = null;
		this.renderFilterRow();
		this.refreshAllOverlays();
		this.renderSidebarAnnotations();
	}

	private renderBatchBar(): void {
		if (!this.batchBarEl) return;
		this.batchBarEl.empty();

		const selected = this.getSelectedAnnotations();
		if (!this.currentFile || (!this.multiSelectMode && selected.length === 0)) {
			this.batchBarEl.addClass("is-hidden");
			return;
		}
		this.batchBarEl.removeClass("is-hidden");

		const topRow = this.batchBarEl.createDiv({ cls: "pnx-batch-top" });
		topRow.createSpan({
			cls: "pnx-batch-count",
			text: `${selected.length} selected`,
		});

		const topLinks = topRow.createDiv({ cls: "pnx-batch-links" });
		const allVisibleSelected =
			this.visibleAnnotationIds.length > 0 &&
			this.visibleAnnotationIds.every((id) => this.selectedIds.has(id));
		if (!allVisibleSelected && this.visibleAnnotationIds.length > 0) {
			const selectAllBtn = topLinks.createEl("button", {
				cls: "pnx-batch-text-btn",
				text: "Select all",
				attr: { type: "button" },
			});
			selectAllBtn.addEventListener("click", () => this.selectAllVisible());
		}

		if (selected.length > 0) {
			const clearBtn = topLinks.createEl("button", {
				cls: "pnx-batch-text-btn",
				text: "Clear",
				attr: { type: "button" },
			});
			clearBtn.addEventListener("click", () => this.clearMultiSelection());
		}

		const doneBtn = topLinks.createEl("button", {
			cls: "pnx-batch-text-btn pnx-batch-done-btn",
			text: "Done",
			attr: { type: "button" },
		});
		doneBtn.addEventListener("click", () => this.exitMultiSelectMode());

		if (selected.length === 0) return;

		const actionRow = this.batchBarEl.createDiv({ cls: "pnx-batch-actions" });
		const targetNote = this.getActiveLinkedNote();

		const syncBtn = actionRow.createEl("button", {
			cls: "pnx-batch-sync-btn",
			attr: {
				type: "button",
				title: targetNote
					? `Sync ${selected.length} selected annotation(s) to "${targetNote.basename}"`
					: "Choose a note to sync selected annotations",
			},
		});
		const syncIcon = syncBtn.createSpan({ cls: "pnx-btn-icon" });
		setIcon(syncIcon, targetNote ? "upload" : "folder-input");
		syncBtn.createSpan({ text: targetNote ? "Sync" : "Sync to…" });
		syncBtn.addEventListener("click", () => {
			if (targetNote) {
				void this.syncAnnotationsToChosenNote(selected, targetNote);
			} else {
				this.openChooseNoteAndSyncModal(selected);
			}
		});

		if (targetNote) {
			this.makeIconButton(
				actionRow,
				"folder-input",
				"Sync selected to another note…",
				() => {
					this.openChooseNoteAndSyncModal(selected);
				},
			);
		}

		actionRow.createDiv({ cls: "pnx-batch-sep" });

		const colorGroup = actionRow.createDiv({ cls: "pnx-batch-colors" });
		for (const opt of HIGHLIGHT_COLORS) {
			const dot = colorGroup.createEl("button", {
				cls: "pnx-color-dot",
				attr: {
					type: "button",
					title: `Set color to ${opt.label}`,
					"aria-label": `Set color to ${opt.label}`,
				},
			});
			dot.style.backgroundColor = opt.hex;
			dot.addEventListener("click", () => {
				if (!this.currentFile) return;
				const ids = selected.map((a) => a.id);
				const changed = this.store.batchUpdateColor(
					this.currentFile.path,
					ids,
					opt.key,
					this.currentFingerprint,
				);
				if (changed > 0) {
					const updatedAnns = ids
						.map((id) =>
							this.store.getAnnotation(
								this.currentFile!.path,
								id,
								this.currentFingerprint,
							),
						)
						.filter((a): a is PdfAnnotation => Boolean(a));
					this.syncUpdatedEmbeddedAnnotations(updatedAnns);
					new Notice(`Updated color for ${changed} annotation(s).`);
				}
			});
		}

		actionRow.createDiv({ cls: "pnx-batch-sep" });

		this.makeIconButton(actionRow, "link", "Copy jump links for selected", () => {
			if (!this.currentFile) return;
			const lines = selected.map((ann) => {
				const url = buildPdfDeepLink(
					this.app,
					this.currentFile!.path,
					ann.page,
					ann.id,
					this.currentFingerprint,
				);
				const snippet = ann.text ? ` ${ann.text.slice(0, 80)}${ann.text.length > 80 ? "…" : ""}` : "";
				return `- [p.${ann.page}](${url})${snippet}`;
			});
			void navigator.clipboard.writeText(lines.join("\n"));
			new Notice(`Copied ${selected.length} jump link(s).`);
		});

		this.makeIconButton(actionRow, "trash-2", "Delete selected annotations", () => {
			if (!this.currentFile) return;
			const ids = selected.map((a) => a.id);
			const pdfPath = this.currentFile.path;
			new ConfirmModal(
				this.app,
				"Delete annotations",
				`Delete ${ids.length} selected annotation(s) from PDFNexus? Linked note blocks will not be removed.`,
				"Delete",
				true,
				() => {
					const removed = this.store.batchDeleteAnnotations(
						pdfPath,
						ids,
						this.currentFingerprint,
					);
					this.syncDeletedEmbeddedAnnotations(ids);
					this.selectedIds.clear();
					this.lastSelectedAnchorId = null;
					if (this.selectedAnnotationId && ids.includes(this.selectedAnnotationId)) {
						this.selectedAnnotationId = null;
					}
					new Notice(`Deleted ${removed} annotation(s).`);
				},
			).open();
		});
	}

	private renderSidebarAnnotations(): void {
		if (!this.sidebarListEl) return;
		this.sidebarListEl.empty();

		if (!this.currentFile) {
			this.visibleAnnotationIds = [];
			this.renderBatchBar();
			return;
		}
		this.pruneMultiSelection();
		const all = this.store.getAnnotations(this.currentFile.path, this.currentFingerprint);
		const targetNote = this.getActiveLinkedNote();

		const filtered = all.filter((ann) => {
			if (this.sidebarFilter === "text") return ann.kind !== "area";
			if (this.sidebarFilter === "area") return ann.kind === "area";
			if (this.sidebarFilter === "unsynced") {
				return targetNote
					? !ann.noteLinks.some((l) => l.notePath === targetNote.path)
					: ann.noteLinks.length === 0;
			}
			return true;
		});
		this.visibleAnnotationIds = filtered.map((a) => a.id);
		this.renderBatchBar();

		if (filtered.length === 0) {
			this.sidebarListEl.createDiv({
				cls: "pnx-empty-list",
				text:
					all.length === 0
						? "Select text or drag with the Crop tool to create your first annotation."
						: "No annotations match this filter.",
			});
			return;
		}

		for (const ann of filtered) {
			const colorInfo = COLOR_MAP[ann.color];
			const preferredLink = this.getPreferredNoteLink(ann);
			const isSyncedToTarget = targetNote
				? ann.noteLinks.some((l) => l.notePath === targetNote.path)
				: ann.noteLinks.length > 0;
			const isChecked = this.selectedIds.has(ann.id);

			const card = this.sidebarListEl.createDiv({
				cls: `pnx-ann-card${ann.id === this.selectedAnnotationId ? " is-selected" : ""}${isChecked ? " is-checked" : ""}`,
				attr: { "data-ann-id": ann.id },
			});
			card.style.borderLeftColor = colorInfo.hex;

			const meta = card.createDiv({ cls: "pnx-card-meta" });
			const metaLeft = meta.createDiv({ cls: "pnx-card-meta-left" });

			if (this.multiSelectMode) {
				const checkBtn = metaLeft.createEl("button", {
					cls: `pnx-card-check${isChecked ? " is-checked" : ""}`,
					attr: {
						type: "button",
						role: "checkbox",
						"aria-checked": String(isChecked),
						"aria-label": `Select annotation on page ${ann.page}`,
						title: "Select (Shift+click for range)",
					},
				});
				if (isChecked) {
					setIcon(checkBtn, "check");
				}
				checkBtn.addEventListener("click", (evt) => {
					evt.stopPropagation();
					this.toggleMultiSelect(ann.id, evt.shiftKey);
				});
			}

			const pageBtn = metaLeft.createEl("button", {
				cls: "pnx-card-page",
				text: `${ann.kind === "area" ? "Image" : ann.kind === "underline" ? "Underline" : "Highlight"} · p.${ann.page}`,
				attr: { type: "button", title: "Jump to PDF location" },
			});
			pageBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				if (this.multiSelectMode || e.metaKey || e.ctrlKey || e.shiftKey) {
					this.toggleMultiSelect(ann.id, e.shiftKey);
					return;
				}
				this.focusAnnotation(ann.id);
			});

			const statusBadge = meta.createSpan({
				cls: `pnx-status-badge ${isSyncedToTarget ? "is-synced" : "is-unsynced"}`,
				text: isSyncedToTarget ? "Synced" : "Unsynced",
			});
			if (ann.noteLinks.length > 0) {
				statusBadge.setAttr(
					"title",
					`Synced to: ${ann.noteLinks.map((l) => l.notePath).join(", ")}`,
				);
			}

			if (ann.kind === "area" && ann.imagePath) {
				const imgFile = this.app.vault.getAbstractFileByPath(ann.imagePath);
				if (imgFile instanceof TFile) {
					const imgWrap = card.createDiv({ cls: "pnx-card-img-wrap" });
					imgWrap.createEl("img", {
						cls: "pnx-card-img",
						attr: { src: this.app.vault.getResourcePath(imgFile), alt: `Page ${ann.page} excerpt` },
					});
				}
			}

			if (ann.text) {
				card.createDiv({ cls: "pnx-card-quote", text: ann.text });
			}

			if (ann.comment) {
				card.createDiv({ cls: "pnx-card-comment", text: ann.comment });
			}

			const footer = card.createDiv({ cls: "pnx-card-actions" });

			if (preferredLink) {
				this.makeIconButton(footer, "arrow-up-right", "Jump to linked note block", () => {
					void openNoteAtAnnotation(
						this.app,
						preferredLink.notePath,
						preferredLink.blockId,
						this.currentFile?.path ?? "",
						this.store.settings.openLinkedNoteInSplit,
					);
				});
			}

			if (isSyncedToTarget) {
				this.makeIconButton(footer, "refresh-cw", "Update block in linked note", () => {
					void this.syncAnnotation(ann, false);
				});
			} else {
				const syncBtn = footer.createEl("button", {
					cls: "pnx-card-sync-btn",
					attr: {
						type: "button",
						title: targetNote
							? `Manually sync to "${targetNote.basename}"`
							: "Choose a note to sync this annotation",
					},
				});
				const syncIcon = syncBtn.createSpan({ cls: "pnx-btn-icon" });
				setIcon(syncIcon, targetNote ? "upload" : "folder-input");
				syncBtn.createSpan({ text: targetNote ? "Sync" : "Sync to…" });
				syncBtn.addEventListener("click", (evt) => {
					evt.stopPropagation();
					if (targetNote) {
						void this.syncAnnotation(ann, false);
					} else {
						this.openChooseNoteAndSyncModal([ann]);
					}
				});
			}

			this.makeIconButton(footer, "pencil", "Edit comment & color", () => {
				this.openEditCommentModal(ann);
			});

			const moreBtn = footer.createEl("button", {
				cls: "pnx-icon-btn",
				attr: { type: "button", title: "More options", "aria-label": "More options" },
			});
			setIcon(moreBtn, "more-horizontal");
			moreBtn.addEventListener("click", (evt) => {
				evt.stopPropagation();
				const menu = new Menu();
				menu.addItem((item) => {
					item.setTitle("Copy PDFNexus jump link")
						.setIcon("link")
						.onClick(() => {
							if (!this.currentFile) return;
							const url = buildPdfDeepLink(
								this.app,
								this.currentFile.path,
								ann.page,
								ann.id,
								this.currentFingerprint,
							);
							void navigator.clipboard.writeText(`[p.${ann.page}](${url})`);
							new Notice("Copied jump link.");
						});
				});
				menu.addItem((item) => {
					item.setTitle("Sync to chosen note…")
						.setIcon("folder-input")
						.onClick(() => {
							this.openChooseNoteAndSyncModal([ann]);
						});
				});
				if (this.linkedNotes.length > 0) {
					for (const note of this.linkedNotes) {
						const alreadyInNote = ann.noteLinks.some((l) => l.notePath === note.path);
						menu.addItem((item) => {
							item.setTitle(
								alreadyInNote
									? `Update in "${note.basename}"`
									: `Sync to "${note.basename}"`,
							)
								.setIcon("file-text")
								.onClick(() => {
									void this.syncAnnotationsToChosenNote([ann], note);
								});
						});
					}
				}
				menu.addSeparator();
				menu.addItem((item) => {
					item.setTitle("Delete annotation")
						.setIcon("trash-2")
						.onClick(() => {
							if (!this.currentFile) return;
							this.store.deleteAnnotation(
								this.currentFile.path,
								ann.id,
								this.currentFingerprint,
							);
							this.syncDeletedEmbeddedAnnotations([ann.id]);
							if (this.selectedAnnotationId === ann.id) {
								this.selectedAnnotationId = null;
							}
						});
				});
				menu.showAtMouseEvent(evt);
			});

			card.addEventListener("click", (evt) => {
				if (this.multiSelectMode || evt.metaKey || evt.ctrlKey || evt.shiftKey) {
					evt.preventDefault();
					this.toggleMultiSelect(ann.id, evt.shiftKey);
					return;
				}
				this.focusAnnotation(ann.id);
			});
		}
	}
}
