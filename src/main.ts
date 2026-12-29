import {
	Notice,
	Plugin,
	TFile,
	WorkspaceLeaf,
	normalizePath,
} from "obsidian";
import { PROTOCOL_ACTION, VIEW_TYPE_PDF_NEXUS } from "./constants";
import { ExportPdfAnnotationsModal, PdfPickerModal } from "./modals";
import {
	findSourcePdfFromNoteFrontmatter,
	hasAnnotationBlockInText,
} from "./noteSync";
import { computePdfFileFingerprint } from "./pdfEngine";
import { exportAnnotationsToVaultPdf } from "./pdfExport";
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
			const rawFile = params.file?.trim() || undefined;
			const rawFp = params.fp?.trim() || undefined;
			const annId = params.ann?.trim() || undefined;
			const parsedPage = params.page ? Number.parseInt(params.page, 10) : undefined;
			const requestedPage =
				parsedPage && !Number.isNaN(parsedPage) ? parsedPage : undefined;

			if (!rawFile && !rawFp && !annId) {
				new Notice("PDFNexus link is missing target parameters.");
				return;
			}

			const resolved = await this.resolvePdfFromProtocolParams(
				rawFile,
				rawFp,
				annId,
				requestedPage,
			);
			if (!resolved) {
				new Notice(
					rawFile
						? `PDF file not found: ${normalizePath(rawFile)}`
						: "Target PDF could not be located in this vault.",
				);
				return;
			}

			await this.openPdfInNexus(resolved.file, resolved.page, annId);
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

		this.addCommand({
			id: "export-annotations-to-pdf",
			name: "Export annotations to PDF",
			checkCallback: (checking) => {
				const view = this.getActiveNexusView();
				if (!view || !view.getCurrentFile()) {
					return false;
				}
				if (!checking) {
					view.openExportPdfModal();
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
					if (this.store.getAnnotations(file.path).length > 0) {
						menu.addItem((item) => {
							item.setTitle("Export PDFNexus annotations to PDF")
								.setIcon("download")
								.onClick(() => {
									this.openExportPdfModalForFile(file);
								});
						});
					}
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

		this.registerEvent(
			this.app.metadataCache.on("changed", (file, data, cache) => {
				if (file.extension.toLowerCase() !== "md") return;
				if (!this.store.hasNoteLinksForNote(file.path)) return;
				const blocks = cache?.blocks;
				this.store.pruneMissingBlocksForNote(
					file.path,
					(blockId) =>
						Boolean(blocks && blockId.toLowerCase() in blocks) ||
						hasAnnotationBlockInText(data, blockId),
					500,
				);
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

	private openExportPdfModalForFile(file: TFile): void {
		let openView: PDFNexusView | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (openView) return;
			if (leaf.view instanceof PDFNexusView) {
				const cur = leaf.view.getCurrentFile();
				if (cur && normalizePath(cur.path) === normalizePath(file.path)) {
					openView = leaf.view;
				}
			}
		});
		if (openView) {
			(openView as PDFNexusView).openExportPdfModal();
			return;
		}

		const docRecord = this.store.getDocument(file.path);
		const annotations = this.store.getAnnotations(file.path);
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

		new ExportPdfAnnotationsModal(this.app, file.basename, counts, (result) => {
			void (async () => {
				try {
					new Notice("Writing annotations to PDF…");
					const exported = await exportAnnotationsToVaultPdf(
						this.app,
						file,
						annotations,
						{
							mode: result.mode,
							copyBaseName: result.copyBaseName,
							includeComments: result.includeComments,
							includeAreas: result.includeAreas,
							preserveFingerprint: docRecord?.fingerprint,
						},
					);
					new Notice(
						`Exported ${exported.exportedCount} annotation(s) to "${exported.file.name}".`,
					);
					if (result.openInNativeAfterExport) {
						await this.openInNativePdf(exported.file);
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

	private findSourcePdfFromNote(noteFile: TFile): TFile | null {
		return findSourcePdfFromNoteFrontmatter(
			this.app,
			noteFile,
			this.store.settings.sourceProperty,
		);
	}

	private async resolvePdfFromProtocolParams(
		rawFile?: string,
		rawFp?: string,
		annId?: string,
		requestedPage?: number,
	): Promise<{ file: TFile; page?: number } | null> {
		const getPdfByPath = (path: string | undefined): TFile | null => {
			if (!path) return null;
			const abstract = this.app.vault.getAbstractFileByPath(normalizePath(path));
			if (abstract instanceof TFile && abstract.extension.toLowerCase() === "pdf") {
				return abstract;
			}
			return null;
		};

		// 1. Direct path match (fast path)
		const directFile = getPdfByPath(rawFile);
		if (directFile) {
			return { file: directFile, page: requestedPage };
		}

		// 2. Fallback via stored annotationId or fingerprint (handles in-Obsidian renames immediately)
		const byAnn = annId ? this.store.findDocumentByAnnotationId(annId) : undefined;
		const byFp = rawFp ? this.store.getDocumentByFingerprint(rawFp) : undefined;
		const matchedDoc = byAnn?.doc ?? byFp;
		const resolvedPage = requestedPage ?? byAnn?.annotation.page;

		const fromStoreFile = getPdfByPath(matchedDoc?.pdfPath);
		if (fromStoreFile) {
			return { file: fromStoreFile, page: resolvedPage };
		}

		const targetFp = (rawFp || matchedDoc?.fingerprint)?.trim();
		const pdfFiles = this.app.vault
			.getFiles()
			.filter((f) => f.extension.toLowerCase() === "pdf");

		// 3. Vault-wide fingerprint scan (handles external renames/moves before the PDF is reopened)
		if (targetFp && pdfFiles.length > 0) {
			const expectedName = (rawFile ?? matchedDoc?.pdfPath ?? "")
				.split("/")
				.pop()
				?.toLowerCase();
			const ordered = [...pdfFiles].sort((a, b) => {
				if (expectedName) {
					const aMatch = a.name.toLowerCase() === expectedName ? 0 : 1;
					const bMatch = b.name.toLowerCase() === expectedName ? 0 : 1;
					if (aMatch !== bMatch) return aMatch - bMatch;
				}
				return b.stat.mtime - a.stat.mtime;
			});

			if (ordered.length > 5) {
				new Notice("Locating moved PDF by fingerprint…");
			}
			const needle = targetFp.toLowerCase();
			for (const candidate of ordered) {
				const candidateFp = await computePdfFileFingerprint(this.app, candidate);
				if (candidateFp && candidateFp.toLowerCase() === needle) {
					await this.store.bindDocumentFingerprint(candidate.path, candidateFp);
					return { file: candidate, page: resolvedPage };
				}
			}
		}

		// 4. Last-resort unique filename match (for legacy links without fingerprint)
		const fallbackName = (rawFile ?? matchedDoc?.pdfPath ?? "")
			.split("/")
			.pop()
			?.toLowerCase();
		if (fallbackName) {
			const sameName = pdfFiles.filter((f) => f.name.toLowerCase() === fallbackName);
			if (sameName.length === 1 && sameName[0]) {
				return { file: sameName[0], page: resolvedPage };
			}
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
