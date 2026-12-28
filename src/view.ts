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
	CreateLinkedNoteModal,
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
	saveAnnotationImage,
	syncAnnotationToNote,
} from "./noteSync";
import {
	SearchHit,
	getPdfJs,
	loadPdfDocument,
	renderAreaSnapshotToPng,
	renderTextLayerOverlay,
	searchPdfPages,
} from "./pdfEngine";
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
	overlayLayerEl: HTMLElement;
	drawLayerEl: HTMLElement;
	baseWidth: number;
	baseHeight: number;
	renderedScale: number | null;
	renderTask: PdfJsRenderTask | null;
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
	private pdfJs: PdfJsLib | null = null;
	private pdfDoc: PdfJsDocumentProxy | null = null;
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

	private linkedNotes: TFile[] = [];
	private activeNotePath: string | null = null;

	private searchOpen = false;
	private searchHits: SearchHit[] = [];
	private searchActiveIdx = -1;
	private searchCancel: { cancelled: boolean } | null = null;

	private pendingOpenPage: number | null = null;
	private pendingAnnotationId: string | null = null;
	private loadToken = 0;

	// UI elements
	private toolbarEl!: HTMLElement;
	private searchBarEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private searchStatusEl!: HTMLElement;
	private searchResultsEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private scrollerEl!: HTMLElement;
	private pagesHostEl!: HTMLElement;
	private sidebarEl!: HTMLElement;
	private sidebarListEl!: HTMLElement;
	private linkedNotesEl!: HTMLElement;
	private syncBarEl!: HTMLElement;
	private filterRowEl!: HTMLElement;
	private pageInputEl!: HTMLInputElement;
	private totalPagesEl!: HTMLElement;
	private zoomLabelEl!: HTMLElement;
	private autoSyncBtnEl!: HTMLElement;
	private toolButtons: Map<ReaderTool, HTMLButtonElement> = new Map();
	private colorButtons: Map<HighlightColorKey, HTMLButtonElement> = new Map();
	private selectionToolbarEl: HTMLElement | null = null;
	private popoverEl: HTMLElement | null = null;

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

	getCurrentFile(): TFile | null {
		return this.currentFile;
	}

	getState(): Record<string, unknown> {
		return {
			file: this.currentFile?.path ?? null,
			page: this.currentPage,
		};
	}

	async setState(
		state: { file?: unknown; page?: unknown },
		result: { history: boolean },
	): Promise<void> {
		await super.setState(state, result);
		const filePath = typeof state.file === "string" ? state.file : null;
		const page = typeof state.page === "number" ? state.page : undefined;
		if (filePath) {
			const file = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
			if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
				await this.loadPdfFile(file, page);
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
		this.buildSearchBar();

		this.bodyEl = this.contentEl.createDiv({ cls: "pnx-body" });
		this.scrollerEl = this.bodyEl.createDiv({ cls: "pnx-scroller" });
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

		this.registerDomEvent(this.pagesHostEl, "mouseup", (evt) => {
			if (this.dragState) return;
			this.handleTextSelection(evt);
		});

		this.registerDomEvent(document, "mousedown", (evt) => {
			const target = evt.target as Node | null;
			if (!target) return;
			if (
				this.selectionToolbarEl &&
				!this.selectionToolbarEl.contains(target)
			) {
				this.hideSelectionToolbar();
			}
			if (
				this.popoverEl &&
				!this.popoverEl.contains(target) &&
				!(target instanceof HTMLElement && target.closest(".pnx-ann-rect"))
			) {
				this.hidePopover();
			}
			if (
				this.selectedAnnotationId &&
				target instanceof HTMLElement &&
				!target.closest(".pnx-ann-rect") &&
				!target.closest(".pnx-popover") &&
				!target.closest(".pnx-ann-card") &&
				!target.closest(".pnx-modal")
			) {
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

		if (!this.currentFile) {
			this.renderEmptyState();
		}
	}

	async onClose(): Promise<void> {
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

		this.makeIconButton(right, "external-link", "Open in Obsidian PDF viewer", () => {
			if (this.currentFile) {
				void this.openInNativePdf(this.currentFile, this.currentPage);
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
		this.searchBarEl = this.contentEl.createDiv({ cls: "pnx-search-bar is-hidden" });

		const row = this.searchBarEl.createDiv({ cls: "pnx-search-row" });
		this.searchInputEl = row.createEl("input", {
			cls: "pnx-search-input",
			attr: { type: "text", placeholder: "Search text in PDF…" },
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
			}, 260);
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
		} else if (this.searchCancel) {
			this.searchCancel.cancelled = true;
		}
	}

	private async runSearch(query: string): Promise<void> {
		if (this.searchCancel) {
			this.searchCancel.cancelled = true;
		}
		this.searchResultsEl.empty();
		this.searchHits = [];
		this.searchActiveIdx = -1;

		const trimmed = query.trim();
		if (!trimmed || !this.pdfDoc) {
			this.searchStatusEl.setText("");
			return;
		}

		const token = { cancelled: false };
		this.searchCancel = token;
		this.searchStatusEl.setText("Searching…");

		const hits = await searchPdfPages(this.pdfDoc, trimmed, token);
		if (token.cancelled) return;

		this.searchHits = hits;
		this.searchStatusEl.setText(hits.length === 0 ? "0 matches" : `${hits.length} matches`);

		for (let i = 0; i < Math.min(hits.length, 40); i++) {
			const hit = hits[i]!;
			const item = this.searchResultsEl.createDiv({ cls: "pnx-search-hit" });
			item.createSpan({ cls: "pnx-search-hit-page", text: `p.${hit.page}` });
			item.createSpan({ cls: "pnx-search-hit-snippet", text: hit.snippet });
			item.addEventListener("click", () => {
				this.searchActiveIdx = i;
				this.highlightActiveSearchHit();
				this.goToPage(hit.page);
			});
		}

		if (hits.length > 0) {
			this.searchActiveIdx = 0;
			this.highlightActiveSearchHit();
		}
	}

	private stepSearchHit(delta: number): void {
		if (this.searchHits.length === 0) return;
		this.searchActiveIdx =
			(this.searchActiveIdx + delta + this.searchHits.length) % this.searchHits.length;
		const hit = this.searchHits[this.searchActiveIdx];
		if (hit) {
			this.highlightActiveSearchHit();
			this.goToPage(hit.page);
		}
	}

	private highlightActiveSearchHit(): void {
		this.searchStatusEl.setText(
			`${this.searchActiveIdx + 1} / ${this.searchHits.length}`,
		);
		const items = this.searchResultsEl.querySelectorAll(".pnx-search-hit");
		items.forEach((el, idx) => {
			el.classList.toggle("is-active", idx === this.searchActiveIdx);
		});
	}

	private buildSidebar(): void {
		this.linkedNotesEl = this.sidebarEl.createDiv({ cls: "pnx-linked-notes" });
		this.syncBarEl = this.sidebarEl.createDiv({ cls: "pnx-sync-bar" });
		this.filterRowEl = this.sidebarEl.createDiv({ cls: "pnx-filter-row" });
		this.sidebarListEl = this.sidebarEl.createDiv({ cls: "pnx-ann-list" });
		this.renderFilterRow();
	}

	private renderFilterRow(): void {
		this.filterRowEl.empty();
		const filters: Array<{ key: SidebarFilter; label: string }> = [
			{ key: "all", label: "All" },
			{ key: "text", label: "Text" },
			{ key: "area", label: "Images" },
			{ key: "unsynced", label: "Unsynced" },
		];
		for (const f of filters) {
			const btn = this.filterRowEl.createEl("button", {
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
	): Promise<void> {
		const token = ++this.loadToken;
		this.pendingOpenPage = targetPage ?? null;
		this.pendingAnnotationId = focusAnnotationId ?? null;

		const isSameFile = this.currentFile?.path === file.path && this.pdfDoc !== null;
		if (isSameFile) {
			if (targetPage) {
				this.goToPage(targetPage);
			}
			if (focusAnnotationId) {
				this.focusAnnotation(focusAnnotationId);
			}
			return;
		}

		await this.teardownPdf();
		this.currentFile = file;
		this.updateHeaderTitle();

		const docRecord = this.store.getDocument(file.path);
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
			const doc = await loadPdfDocument(this.app, file);
			if (token !== this.loadToken) {
				await doc.destroy();
				return;
			}
			this.pdfDoc = doc;
			this.totalPages = doc.numPages;
			this.totalPagesEl.setText(`/ ${this.totalPages}`);
			this.pageInputEl.max = String(this.totalPages);

			this.refreshLinkedNotes();
			await this.buildPageSlots();
			this.setupIntersectionObserver();
			this.renderSidebarAnnotations();

			const initialPage =
				this.pendingOpenPage ??
				(docRecord?.lastOpenedPage && docRecord.lastOpenedPage <= this.totalPages
					? docRecord.lastOpenedPage
					: 1);

			window.setTimeout(() => {
				this.goToPage(initialPage, false);
				if (this.pendingAnnotationId) {
					this.focusAnnotation(this.pendingAnnotationId);
					this.pendingAnnotationId = null;
				}
			}, 60);
		} catch (error) {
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
			slot.renderTask?.cancel();
			slot.renderTask = null;
		}
		this.pageSlots = [];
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

	private async buildPageSlots(): Promise<void> {
		if (!this.pdfDoc) return;
		this.pagesHostEl.empty();
		this.pageSlots = [];

		const firstPage = await this.pdfDoc.getPage(1);
		const firstViewport = firstPage.getViewport({ scale: 1 });

		const fragment = document.createDocumentFragment();
		for (let p = 1; p <= this.totalPages; p++) {
			const wrapperEl = document.createElement("div");
			wrapperEl.className = "pnx-page";
			wrapperEl.dataset.pageNumber = String(p);
			wrapperEl.style.width = `${Math.round(firstViewport.width * this.zoom)}px`;
			wrapperEl.style.height = `${Math.round(firstViewport.height * this.zoom)}px`;

			const canvasEl = document.createElement("canvas");
			canvasEl.className = "pnx-page-canvas";
			wrapperEl.appendChild(canvasEl);

			const textLayerEl = document.createElement("div");
			textLayerEl.className = "pnx-text-layer textLayer";
			wrapperEl.appendChild(textLayerEl);

			const overlayLayerEl = document.createElement("div");
			overlayLayerEl.className = "pnx-annotation-layer";
			wrapperEl.appendChild(overlayLayerEl);

			const drawLayerEl = document.createElement("div");
			drawLayerEl.className = "pnx-draw-layer";
			this.bindAreaDrawEvents(drawLayerEl, p);
			wrapperEl.appendChild(drawLayerEl);

			const pageBadge = document.createElement("div");
			pageBadge.className = "pnx-page-badge";
			pageBadge.textContent = String(p);
			wrapperEl.appendChild(pageBadge);

			const slot: PageSlot = {
				pageNumber: p,
				wrapperEl,
				canvasEl,
				textLayerEl,
				overlayLayerEl,
				drawLayerEl,
				baseWidth: firstViewport.width,
				baseHeight: firstViewport.height,
				renderedScale: null,
				renderTask: null,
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
		if (slot.renderedScale === this.zoom || slot.isRendering) return;

		slot.isRendering = true;
		const targetScale = this.zoom;

		try {
			const page = await this.pdfDoc.getPage(slot.pageNumber);
			if (this.zoom !== targetScale || !this.pdfDoc) {
				slot.isRendering = false;
				return;
			}

			const baseVp = page.getViewport({ scale: 1 });
			slot.baseWidth = baseVp.width;
			slot.baseHeight = baseVp.height;

			const viewport = page.getViewport({ scale: targetScale });
			const dpr = window.devicePixelRatio || 1;
			const cssWidth = Math.round(viewport.width);
			const cssHeight = Math.round(viewport.height);

			slot.wrapperEl.style.width = `${cssWidth}px`;
			slot.wrapperEl.style.height = `${cssHeight}px`;

			slot.canvasEl.width = Math.max(1, Math.floor(viewport.width * dpr));
			slot.canvasEl.height = Math.max(1, Math.floor(viewport.height * dpr));
			slot.canvasEl.style.width = `${cssWidth}px`;
			slot.canvasEl.style.height = `${cssHeight}px`;

			const ctx = slot.canvasEl.getContext("2d");
			if (!ctx) return;

			slot.renderTask?.cancel();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.fillStyle = "#ffffff";
			ctx.fillRect(0, 0, slot.canvasEl.width, slot.canvasEl.height);

			const renderTask = page.render({
				canvasContext: ctx,
				viewport,
				transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
			});
			slot.renderTask = renderTask;
			await renderTask.promise;

			if (this.zoom !== targetScale || !this.pdfDoc) return;

			const textContent = await page.getTextContent();
			if (this.zoom !== targetScale || !this.pdfDoc) return;

			await renderTextLayerOverlay(this.pdfJs, textContent, slot.textLayerEl, viewport);
			slot.renderedScale = targetScale;
			this.renderPageOverlays(slot);
		} catch (err) {
			if (err && typeof err === "object" && "name" in err && err.name === "RenderingCancelledException") {
				return;
			}
			console.error(`PDFNexus failed rendering page ${slot.pageNumber}:`, err);
		} finally {
			slot.isRendering = false;
			slot.renderTask = null;
		}
	}

	setZoom(nextZoom: number): void {
		const clamped = Math.max(0.4, Math.min(3.5, Math.round(nextZoom * 20) / 20));
		if (Math.abs(clamped - this.zoom) < 0.01) return;

		const anchorPage = this.currentPage;
		this.zoom = clamped;
		this.zoomLabelEl.setText(`${Math.round(this.zoom * 100)}%`);
		if (this.currentFile) {
			this.store.setDocumentState(this.currentFile.path, { lastZoom: this.zoom });
		}

		for (const slot of this.pageSlots) {
			slot.renderTask?.cancel();
			slot.renderedScale = null;
			slot.wrapperEl.style.width = `${Math.round(slot.baseWidth * this.zoom)}px`;
			slot.wrapperEl.style.height = `${Math.round(slot.baseHeight * this.zoom)}px`;
		}

		this.goToPage(anchorPage, false);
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

	goToPage(pageNumber: number, persist = true): void {
		if (this.totalPages === 0) return;
		const clamped = Math.max(1, Math.min(this.totalPages, pageNumber));
		this.currentPage = clamped;
		this.pageInputEl.value = String(clamped);
		const slot = this.pageSlots[clamped - 1];
		if (slot) {
			slot.wrapperEl.scrollIntoView({ behavior: "auto", block: "start" });
			void this.renderPage(slot);
		}
		if (persist && this.currentFile) {
			this.store.setDocumentState(this.currentFile.path, { lastOpenedPage: clamped });
		}
	}

	focusAnnotation(annotationId: string): void {
		if (!this.currentFile) return;
		const ann = this.store.getAnnotation(this.currentFile.path, annotationId);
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
		if (this.pageSlots.length === 0) return;
		const scrollTop = this.scrollerEl.scrollTop + this.scrollerEl.clientHeight * 0.25;
		let best = this.currentPage;
		for (const slot of this.pageSlots) {
			if (slot.wrapperEl.offsetTop <= scrollTop) {
				best = slot.pageNumber;
			} else {
				break;
			}
		}
		if (best !== this.currentPage) {
			this.currentPage = best;
			this.pageInputEl.value = String(best);
			if (this.currentFile) {
				this.store.setDocumentState(this.currentFile.path, { lastOpenedPage: best });
			}
		}
	}

	private renderPageOverlays(slot: PageSlot): void {
		slot.overlayLayerEl.empty();
		if (!this.currentFile) return;
		const anns = this.store.getAnnotationsForPage(this.currentFile.path, slot.pageNumber);

		for (const ann of anns) {
			const colorInfo = COLOR_MAP[ann.color];
			const isSelected = ann.id === this.selectedAnnotationId;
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
					const badge = el.createSpan({ cls: "pnx-ann-linked-dot" });
					badge.style.backgroundColor = colorInfo.borderRgba;
				}

				el.addEventListener("click", (evt) => {
					evt.stopPropagation();
					// Snapshot the clicked rect before refreshAllOverlays() recreates DOM nodes.
					const anchorRect = el.getBoundingClientRect();
					this.selectedAnnotationId = ann.id;
					this.refreshAllOverlays();
					this.renderSidebarAnnotations();
					this.showAnnotationPopover(ann, anchorRect, evt.clientX);
				});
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

	private handleTextSelection(evt: MouseEvent): void {
		if (!this.currentFile) return;
		const selection = window.getSelection();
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
			range.commonAncestorContainer instanceof HTMLElement
				? range.commonAncestorContainer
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
		const bar = document.body.createDiv({ cls: "pnx-selection-bar" });
		const estimatedWidth = 280;
		const centerX = selectionBounds.left + selectionBounds.width / 2;
		const left = Math.max(12, Math.min(window.innerWidth - estimatedWidth - 12, centerX - estimatedWidth / 2));
		const aboveTop = selectionBounds.top - 46;
		const top = aboveTop >= 12 ? aboveTop : Math.min(window.innerHeight - 52, selectionBounds.bottom + 8);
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
				window.getSelection()?.removeAllRanges();
				this.hideSelectionToolbar();
				void this.createTextAnnotation(pageNumber, "highlight", opt.key, text, rects, false);
			});
		}

		bar.createDiv({ cls: "pnx-sep" });

		const ulBtn = this.makeIconButton(bar, "underline", "Underline", () => {
			window.getSelection()?.removeAllRanges();
			this.hideSelectionToolbar();
			void this.createTextAnnotation(pageNumber, "underline", this.activeColor, text, rects, false);
		});
		ulBtn.addEventListener("mousedown", (e) => e.preventDefault());

		const commentBtn = this.makeIconButton(bar, "message-square-plus", "Highlight with comment", () => {
			window.getSelection()?.removeAllRanges();
			this.hideSelectionToolbar();
			void this.createTextAnnotation(pageNumber, "highlight", this.activeColor, text, rects, true);
		});
		commentBtn.addEventListener("mousedown", (e) => e.preventDefault());

		const copyBtn = this.makeIconButton(bar, "copy", "Copy text", () => {
			void navigator.clipboard.writeText(text);
			new Notice("Copied selected text.");
			this.hideSelectionToolbar();
		});
		copyBtn.addEventListener("mousedown", (e) => e.preventDefault());

		this.selectionToolbarEl = bar;
	}

	private hideSelectionToolbar(): void {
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
				window.removeEventListener("mousemove", onMove);
				window.removeEventListener("mouseup", onUp);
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

			window.addEventListener("mousemove", onMove);
			window.addEventListener("mouseup", onUp);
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
					const ann = this.store.addAnnotation({
						pdfPath: this.currentFile!.path,
						page,
						kind,
						color: result.color,
						text,
						comment: result.comment,
						rects,
					});
					this.selectedAnnotationId = ann.id;
					if (result.syncNow || this.store.settings.autoSyncNewAnnotations) {
						void this.syncAnnotation(ann, false);
					}
				},
			).open();
			return;
		}

		const ann = this.store.addAnnotation({
			pdfPath: this.currentFile.path,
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
				page: pageNumber,
				kind: "area",
				color: this.activeColor,
				text: "",
				comment: "",
				rects: [rect],
			});
			createdId = tempAnn.id;
			const imgFile = await saveAnnotationImage(
				this.app,
				this.currentFile,
				pageNumber,
				tempAnn.id,
				pngData,
				this.store.settings.assetsFolder,
			);
			tempAnn.imagePath = normalizePath(imgFile.path);
			this.store.scheduleSave();
			this.selectedAnnotationId = tempAnn.id;
			this.renderSidebarAnnotations();
			this.refreshAllOverlays();

			if (this.store.settings.autoSyncNewAnnotations && this.getActiveLinkedNote()) {
				await this.syncAnnotation(tempAnn, true);
			} else {
				new Notice(`Image excerpt saved (${imgFile.name}).`);
			}
		} catch (error) {
			if (createdId && this.currentFile) {
				this.store.deleteAnnotation(this.currentFile.path, createdId);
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
		const pop = document.body.createDiv({ cls: "pnx-popover" });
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

		const colorRow = pop.createDiv({ cls: "pnx-popover-colors" });
		for (const opt of HIGHLIGHT_COLORS) {
			const dot = colorRow.createEl("button", {
				cls: `pnx-color-dot${opt.key === ann.color ? " is-active" : ""}`,
				attr: { type: "button", title: opt.label },
			});
			dot.style.backgroundColor = opt.hex;
			dot.addEventListener("click", () => {
				if (!this.currentFile) return;
				this.store.updateAnnotation(this.currentFile.path, ann.id, { color: opt.key });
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
			const link = buildPdfDeepLink(this.app, this.currentFile.path, ann.page, ann.id);
			void navigator.clipboard.writeText(`[p.${ann.page}](${link})`);
			new Notice("Copied PDFNexus jump link.");
			this.hidePopover();
		});

		this.makeActionBtn(actions, "trash-2", "Delete", () => {
			if (!this.currentFile) return;
			this.hidePopover();
			this.store.deleteAnnotation(this.currentFile.path, ann.id);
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
			Math.min(window.innerWidth - popWidth - 12, preferredLeft),
		);
		const belowTop = anchorRect.bottom + 8;
		const aboveTop = anchorRect.top - popHeight - 8;
		const top =
			belowTop + popHeight <= window.innerHeight - 12
				? belowTop
				: aboveTop >= 12
					? aboveTop
					: Math.max(12, window.innerHeight - popHeight - 12);

		pop.style.left = `${left}px`;
		pop.style.top = `${top}px`;
		pop.style.visibility = "visible";

		this.popoverEl = pop;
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
				const updated = this.store.updateAnnotation(this.currentFile.path, ann.id, {
					comment: result.comment,
					color: result.color,
				});
				if (updated && result.syncNow) {
					void this.syncAnnotation(updated, false);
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

		const savedNote = this.store.getDocument(this.currentFile.path)?.lastNotePath;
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
				});
				const radio = row.createEl("input", {
					attr: {
						type: "radio",
						name: "pnx-target-note",
						"aria-label": `Select ${note.basename} as sync target`,
					},
				});
				radio.checked = isActive;
				radio.addEventListener("change", () => {
					this.activeNotePath = note.path;
					if (this.currentFile) {
						this.store.setDocumentState(this.currentFile.path, {
							lastNotePath: note.path,
						});
					}
					this.refreshLinkedNotesUi();
					this.renderSidebarAnnotations();
				});

				const nameEl = row.createSpan({ cls: "pnx-note-name", text: note.basename });
				nameEl.setAttr("title", note.path);
				nameEl.addEventListener("click", () => {
					this.activeNotePath = note.path;
					if (this.currentFile) {
						this.store.setDocumentState(this.currentFile.path, {
							lastNotePath: note.path,
						});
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
		);
		const total = this.store.getAnnotations(this.currentFile.path).length;

		this.syncBarEl.createSpan({
			cls: "pnx-sync-summary",
			text: `${total} annotations · ${unsynced.length} unsynced`,
		});

		if (unsynced.length > 0) {
			const syncBtns = this.syncBarEl.createDiv({ cls: "pnx-sync-btns" });
			if (targetNote) {
				const syncAllBtn = syncBtns.createEl("button", {
					cls: "pnx-sync-all-btn",
					text: `Add ${unsynced.length} to note`,
					attr: {
						type: "button",
						title: `Sync ${unsynced.length} unsynced annotation(s) to "${targetNote.basename}"`,
					},
				});
				syncAllBtn.addEventListener("click", () => {
					void this.syncAllUnsynced(targetNote);
				});
			}
			const chooseBtn = this.makeIconButton(
				syncBtns,
				"folder-input",
				targetNote
					? `Choose another note for ${unsynced.length} unsynced annotation(s)…`
					: `Choose a note to sync ${unsynced.length} unsynced annotation(s)…`,
				() => {
					this.openChooseNoteAndSyncModal(unsynced);
				},
			);
			if (!targetNote) {
				chooseBtn.addClass("pnx-sync-choose-primary");
			}
		}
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
					this.store.setDocumentState(pdf.path, { lastNotePath: note.path });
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
				this.store.setDocumentState(pdf.path, { lastNotePath: note.path });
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
				);
				this.store.recordNoteLink(pdf.path, ann.id, note.path, blockId);
				syncedCount += 1;
			} catch (error) {
				console.error("PDFNexus sync error:", error);
			}
		}

		this.activeNotePath = note.path;
		this.store.setDocumentState(pdf.path, { lastNotePath: note.path });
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
			);
			this.store.recordNoteLink(this.currentFile.path, ann.id, note.path, blockId);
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

	private async syncAllUnsynced(note: TFile): Promise<void> {
		if (!this.currentFile) return;
		const unsynced = this.store.getUnsyncedAnnotations(this.currentFile.path, note.path);
		if (unsynced.length === 0) return;

		let count = 0;
		for (const ann of unsynced) {
			try {
				const blockId = await syncAnnotationToNote(
					this.app,
					this.currentFile,
					note,
					ann,
					this.store.settings,
				);
				this.store.recordNoteLink(this.currentFile.path, ann.id, note.path, blockId);
				count += 1;
			} catch (error) {
				console.error("PDFNexus bulk sync error:", error);
			}
		}
		new Notice(`Added ${count} annotation(s) to "${note.basename}".`);
	}

	private renderSidebarAnnotations(): void {
		if (!this.sidebarListEl) return;
		this.sidebarListEl.empty();

		if (!this.currentFile) return;
		const all = this.store.getAnnotations(this.currentFile.path);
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

			const card = this.sidebarListEl.createDiv({
				cls: `pnx-ann-card${ann.id === this.selectedAnnotationId ? " is-selected" : ""}`,
				attr: { "data-ann-id": ann.id },
			});
			card.style.borderLeftColor = colorInfo.hex;

			const meta = card.createDiv({ cls: "pnx-card-meta" });
			const pageBtn = meta.createEl("button", {
				cls: "pnx-card-page",
				text: `${ann.kind === "area" ? "Image" : ann.kind === "underline" ? "Underline" : "Highlight"} · p.${ann.page}`,
				attr: { type: "button", title: "Jump to PDF location" },
			});
			pageBtn.addEventListener("click", (e) => {
				e.stopPropagation();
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
							this.store.deleteAnnotation(this.currentFile.path, ann.id);
							if (this.selectedAnnotationId === ann.id) {
								this.selectedAnnotationId = null;
							}
						});
				});
				menu.showAtMouseEvent(evt);
			});

			card.addEventListener("click", () => {
				this.focusAnnotation(ann.id);
			});
		}
	}
}
