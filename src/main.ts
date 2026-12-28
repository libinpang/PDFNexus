import {
	Notice,
	Plugin,
	TFile,
	WorkspaceLeaf,
	normalizePath,
} from "obsidian";
import { PROTOCOL_ACTION, VIEW_TYPE_PDF_NEXUS } from "./constants";
import { PdfPickerModal } from "./modals";
import { extractWikilinkTarget } from "./noteSync";
import { PDFNexusSettingTab } from "./settings";
import { PDFNexusStore } from "./store";
import { PDFNexusView } from "./view";

export default class PDFNexusPlugin extends Plugin {
	store!: PDFNexusStore;
	private bypassNativeRedirectPaths: Set<string> = new Set();

	async onload(): Promise<void> {
		this.store = new PDFNexusStore(this);
		await this.store.load();

		this.registerView(
			VIEW_TYPE_PDF_NEXUS,
			(leaf) =>
				new PDFNexusView(leaf, this.store, async (file, page) => {
					await this.openInNativePdf(file, page);
				}),
		);

		this.registerObsidianProtocolHandler(PROTOCOL_ACTION, async (params) => {
			const rawFile = params.file;
			if (!rawFile) {
				new Notice("PDFNexus link is missing the file parameter.");
				return;
			}
			const filePath = normalizePath(rawFile);
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (!(file instanceof TFile)) {
				new Notice(`PDF file not found: ${filePath}`);
				return;
			}
			const page = params.page ? Number.parseInt(params.page, 10) : undefined;
			const annId = params.ann || undefined;
			await this.openPdfInNexus(
				file,
				page && !Number.isNaN(page) ? page : undefined,
				annId,
			);
		});

		this.addRibbonIcon("file-text", "Open PDF in PDFNexus", () => {
			new PdfPickerModal(this.app, (file) => {
				void this.openPdfInNexus(file);
			}).open();
		});

		this.addCommand({
			id: "open-pdf",
			name: "Open PDF in PDFNexus",
			callback: () => {
				new PdfPickerModal(this.app, (file) => {
					void this.openPdfInNexus(file);
				}).open();
			},
		});

		this.addCommand({
			id: "open-active-pdf",
			name: "Open current PDF in PDFNexus",
			checkCallback: (checking) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (!activeFile || activeFile.extension.toLowerCase() !== "pdf") {
					return false;
				}
				if (!checking) {
					void this.openPdfInNexus(activeFile);
				}
				return true;
			},
		});

		this.addCommand({
			id: "create-linked-note",
			name: "Create linked note for current PDF",
			checkCallback: (checking) => {
				const view = this.getActiveNexusView();
				if (!view || !view.getCurrentFile()) {
					return false;
				}
				if (!checking) {
					view.openCreateNoteModal();
				}
				return true;
			},
		});

		this.addCommand({
			id: "link-existing-note",
			name: "Link existing note to current PDF",
			checkCallback: (checking) => {
				const view = this.getActiveNexusView();
				if (!view || !view.getCurrentFile()) {
					return false;
				}
				if (!checking) {
					view.openLinkExistingNoteModal();
				}
				return true;
			},
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile)) return;
				if (file.extension.toLowerCase() === "pdf") {
					menu.addItem((item) => {
						item.setTitle("Open in PDFNexus")
							.setIcon("file-text")
							.onClick(() => {
								void this.openPdfInNexus(file);
							});
					});
				} else if (file.extension.toLowerCase() === "md") {
					const sourcePdf = this.findSourcePdfFromNote(file);
					if (sourcePdf) {
						menu.addItem((item) => {
							item.setTitle("Open source PDF in PDFNexus")
								.setIcon("file-text")
								.onClick(() => {
									void this.openPdfInNexus(sourcePdf);
								});
						});
					}
				}
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (!leaf || !this.store.settings.autoOpenPdfInNexus) return;
				if (leaf.view.getViewType() !== "pdf") return;

				const state = leaf.getViewState();
				const filePath =
					typeof state.state?.file === "string"
						? normalizePath(state.state.file)
						: null;
				if (!filePath) return;

				if (this.bypassNativeRedirectPaths.has(filePath)) {
					this.bypassNativeRedirectPaths.delete(filePath);
					return;
				}

				const file = this.app.vault.getAbstractFileByPath(filePath);
				if (!(file instanceof TFile)) return;

				void leaf.setViewState({
					type: VIEW_TYPE_PDF_NEXUS,
					active: true,
					state: { file: file.path },
				});
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				this.store.handleRename(oldPath, file.path);
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.store.handleDelete(file.path);
			}),
		);

		this.addSettingTab(new PDFNexusSettingTab(this.app, this));
	}

	onunload(): void {
		this.store.dispose();
	}

	private getActiveNexusView(): PDFNexusView | null {
		return this.app.workspace.getActiveViewOfType(PDFNexusView);
	}

	private findSourcePdfFromNote(noteFile: TFile): TFile | null {
		const propKey = this.store.settings.sourceProperty.trim();
		if (!propKey) return null;
		const fm = this.app.metadataCache.getFileCache(noteFile)?.frontmatter;
		if (!fm || !(propKey in fm)) return null;

		const raw: unknown = fm[propKey];
		const candidate =
			typeof raw === "string"
				? raw
				: Array.isArray(raw) && typeof raw[0] === "string"
					? raw[0]
					: null;
		if (!candidate) return null;

		const target = extractWikilinkTarget(candidate) ?? candidate.trim();
		const dest = this.app.metadataCache.getFirstLinkpathDest(target, noteFile.path);
		if (dest instanceof TFile && dest.extension.toLowerCase() === "pdf") {
			return dest;
		}
		return null;
	}

	async openPdfInNexus(
		file: TFile,
		page?: number,
		annotationId?: string,
	): Promise<PDFNexusView> {
		let existingLeaf: WorkspaceLeaf | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (existingLeaf) return;
			if (leaf.view instanceof PDFNexusView) {
				const current = leaf.view.getCurrentFile();
				if (current && normalizePath(current.path) === normalizePath(file.path)) {
					existingLeaf = leaf;
				}
			}
		});

		const leaf = existingLeaf ?? this.app.workspace.getLeaf("tab");
		if (!existingLeaf) {
			await leaf.setViewState({
				type: VIEW_TYPE_PDF_NEXUS,
				active: true,
				state: { file: file.path, page },
			});
		} else {
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
		}

		await this.app.workspace.revealLeaf(leaf);
		const view = leaf.view as PDFNexusView;
		await view.loadPdfFile(file, page, annotationId);
		return view;
	}

	async openInNativePdf(file: TFile, page?: number): Promise<void> {
		this.bypassNativeRedirectPaths.add(normalizePath(file.path));
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file, {
			active: true,
			eState: page ? { subpath: `#page=${page}` } : undefined,
		});
		window.setTimeout(() => {
			this.bypassNativeRedirectPaths.delete(normalizePath(file.path));
		}, 1500);
	}
}
