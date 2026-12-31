import { App, FuzzySuggestModal, Modal, Setting, TFile, setIcon } from "obsidian";
import { HIGHLIGHT_COLORS } from "./constants";
import { FolderSuggest } from "./folderSuggest";
import type { HighlightColorKey } from "./types";

export class PdfPickerModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly onChoose: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder("Select a PDF file to open in PDFNexus…");
	}

	getItems(): TFile[] {
		return this.app.vault
			.getFiles()
			.filter((file) => file.extension.toLowerCase() === "pdf")
			.sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onChoose(item);
	}
}

export class LinkExistingNoteModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly onChoose: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder("Select a Markdown note to link with this PDF…");
	}

	getItems(): TFile[] {
		return this.app.vault
			.getMarkdownFiles()
			.sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onChoose(item);
	}
}

export interface CreateLinkedNoteResult {
	title: string;
	folder: string;
	openAfterCreate: boolean;
}

export class CreateLinkedNoteModal extends Modal {
	private titleValue: string;
	private folderValue: string;
	private openAfterCreate = true;
	private folderSuggest: FolderSuggest | null = null;

	constructor(
		app: App,
		defaultTitle: string,
		defaultFolder: string,
		private readonly sourceProperty: string,
		private readonly pdfPath: string,
		private readonly onSubmit: (result: CreateLinkedNoteResult) => void,
	) {
		super(app);
		this.titleValue = defaultTitle;
		this.folderValue = defaultFolder;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pnx-modal");

		contentEl.createEl("h2", { text: "Create linked note" });

		new Setting(contentEl)
			.setName("Note title")
			.setDesc("The filename for the new Markdown note.")
			.addText((text) => {
				text.setValue(this.titleValue);
				text.onChange((val) => {
					this.titleValue = val;
				});
				window.setTimeout(() => {
					text.inputEl.focus();
					text.inputEl.select();
				}, 20);
			});

		new Setting(contentEl)
			.setName("Folder")
			.setDesc("Leave blank to create in the vault root.")
			.addText((text) => {
				this.folderSuggest = new FolderSuggest(this.app, text.inputEl, (folderPath) => {
					this.folderValue = folderPath;
				});
				text.setPlaceholder("e.g. Notes/Reading");
				text.setValue(this.folderValue);
				text.onChange((val) => {
					this.folderValue = val;
				});
			});

		new Setting(contentEl)
			.setName("Open note after creating")
			.addToggle((toggle) => {
				toggle.setValue(this.openAfterCreate);
				toggle.onChange((val) => {
					this.openAfterCreate = val;
				});
			});

		const preview = contentEl.createDiv({ cls: "pnx-modal-preview" });
		preview.createEl("div", {
			cls: "pnx-modal-preview-label",
			text: "Frontmatter property added automatically:",
		});
		preview.createEl("code", {
			text: `${this.sourceProperty}: "[[${this.pdfPath}]]"`,
		});

		const buttonRow = contentEl.createDiv({ cls: "pnx-modal-actions" });
		const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		const createBtn = buttonRow.createEl("button", {
			text: "Create note",
			cls: "mod-cta",
		});
		createBtn.addEventListener("click", () => {
			this.onSubmit({
				title: this.titleValue.trim(),
				folder: this.folderValue.trim(),
				openAfterCreate: this.openAfterCreate,
			});
			this.close();
		});
	}

	onClose(): void {
		this.folderSuggest?.close();
		this.folderSuggest = null;
		this.contentEl.empty();
	}
}

export interface CommentModalResult {
	comment: string;
	color: HighlightColorKey;
	syncNow: boolean;
}

export class AnnotationCommentModal extends Modal {
	private commentValue: string;
	private colorValue: HighlightColorKey;

	constructor(
		app: App,
		private readonly heading: string,
		private readonly excerptText: string,
		initialComment: string,
		initialColor: HighlightColorKey,
		private readonly canSync: boolean,
		private readonly isAlreadySynced: boolean,
		private readonly onSubmit: (result: CommentModalResult) => void,
	) {
		super(app);
		this.commentValue = initialComment;
		this.colorValue = initialColor;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pnx-modal");

		contentEl.createEl("h2", { text: this.heading });

		if (this.excerptText) {
			const quote = contentEl.createDiv({ cls: "pnx-modal-quote" });
			quote.setText(
				this.excerptText.length > 260
					? `${this.excerptText.slice(0, 260)}…`
					: this.excerptText,
			);
		}

		const colorRow = contentEl.createDiv({ cls: "pnx-modal-color-row" });
		colorRow.createSpan({ text: "Color:", cls: "pnx-modal-color-label" });
		const dotButtons: HTMLButtonElement[] = [];
		for (const opt of HIGHLIGHT_COLORS) {
			const btn = colorRow.createEl("button", {
				cls: "pnx-color-dot",
				attr: { "aria-label": opt.label, title: opt.label, type: "button" },
			});
			btn.style.backgroundColor = opt.hex;
			if (opt.key === this.colorValue) btn.addClass("is-active");
			btn.addEventListener("click", () => {
				this.colorValue = opt.key;
				for (const other of dotButtons) other.removeClass("is-active");
				btn.addClass("is-active");
			});
			dotButtons.push(btn);
		}

		const textarea = contentEl.createEl("textarea", {
			cls: "pnx-modal-textarea",
			attr: { placeholder: "Add your note or comment…", rows: "4" },
		});
		textarea.value = this.commentValue;
		textarea.addEventListener("input", () => {
			this.commentValue = textarea.value;
		});
		window.setTimeout(() => textarea.focus(), 20);

		const buttonRow = contentEl.createDiv({ cls: "pnx-modal-actions" });
		const cancelBtn = this.createActionButton(
			buttonRow,
			"Cancel",
			"x",
			"pnx-modal-btn pnx-modal-btn-cancel",
		);
		cancelBtn.addEventListener("click", () => this.close());

		const saveBtn = this.createActionButton(
			buttonRow,
			"Save",
			"check",
			this.canSync
				? "pnx-modal-btn pnx-modal-btn-secondary"
				: "pnx-modal-btn pnx-modal-btn-primary mod-cta",
		);
		saveBtn.addEventListener("click", () => {
			this.onSubmit({
				comment: this.commentValue,
				color: this.colorValue,
				syncNow: false,
			});
			this.close();
		});

		if (this.canSync) {
			const syncBtn = this.createActionButton(
				buttonRow,
				this.isAlreadySynced ? "Save & update note" : "Save & add to note",
				this.isAlreadySynced ? "refresh-cw" : "file-plus",
				"pnx-modal-btn pnx-modal-btn-primary mod-cta",
			);
			syncBtn.addEventListener("click", () => {
				this.onSubmit({
					comment: this.commentValue,
					color: this.colorValue,
					syncNow: true,
				});
				this.close();
			});
		}
	}

	private createActionButton(
		parent: HTMLElement,
		label: string,
		iconName: string,
		cls: string,
	): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls,
			attr: { type: "button" },
		});
		const iconEl = btn.createSpan({
			cls: "pnx-modal-btn-icon",
			attr: { "aria-hidden": "true" },
		});
		setIcon(iconEl, iconName);
		btn.createSpan({ text: label });
		return btn;
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly message: string,
		private readonly confirmLabel: string,
		private readonly isWarning: boolean,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pnx-modal");

		contentEl.createEl("h2", { text: this.title });
		contentEl.createEl("p", { text: this.message, cls: "pnx-modal-message" });

		const buttonRow = contentEl.createDiv({ cls: "pnx-modal-actions" });
		const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		const confirmBtn = buttonRow.createEl("button", {
			text: this.confirmLabel,
			cls: this.isWarning ? "mod-warning" : "mod-cta",
		});
		confirmBtn.addEventListener("click", () => {
			this.onConfirm();
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface ExportPdfModalResult {
	mode: "copy" | "overwrite";
	copyBaseName: string;
	includeComments: boolean;
	includeAreas: boolean;
	openInNativeAfterExport: boolean;
}

export interface ExportPdfAnnotationCounts {
	total: number;
	highlights: number;
	underlines: number;
	areas: number;
}

export class ExportPdfAnnotationsModal extends Modal {
	private mode: "copy" | "overwrite" = "copy";
	private copyBaseName: string;
	private includeComments = true;
	private includeAreas = true;
	private openInNativeAfterExport = true;

	constructor(
		app: App,
		private readonly pdfBaseName: string,
		private readonly counts: ExportPdfAnnotationCounts,
		private readonly onSubmit: (result: ExportPdfModalResult) => void,
	) {
		super(app);
		this.copyBaseName = `${pdfBaseName} (annotated)`;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pnx-modal");

		contentEl.createEl("h2", { text: "Export annotations to PDF" });

		const parts: string[] = [];
		if (this.counts.highlights > 0) {
			parts.push(
				`${this.counts.highlights} highlight${this.counts.highlights === 1 ? "" : "s"}`,
			);
		}
		if (this.counts.underlines > 0) {
			parts.push(
				`${this.counts.underlines} underline${this.counts.underlines === 1 ? "" : "s"}`,
			);
		}
		if (this.counts.areas > 0) {
			parts.push(`${this.counts.areas} area box${this.counts.areas === 1 ? "" : "es"}`);
		}
		contentEl.createEl("p", {
			cls: "pnx-modal-message",
			text: `Write ${this.counts.total} PDFNexus annotation${this.counts.total === 1 ? "" : "s"} (${parts.join(", ")}) as standard PDF annotations readable in Preview, Acrobat, Zotero, and other PDF viewers.`,
		});

		const detailContainer = contentEl.createDiv();
		let exportBtn: HTMLButtonElement | null = null;

		const renderModeDetail = (): void => {
			detailContainer.empty();
			if (this.mode === "copy") {
				new Setting(detailContainer)
					.setName("Output filename")
					.setDesc("Saved in the same folder as the original PDF (.pdf added automatically).")
					.addText((text) => {
						text.setPlaceholder(`${this.pdfBaseName} (annotated)`);
						text.setValue(this.copyBaseName);
						text.onChange((val) => {
							this.copyBaseName = val;
						});
					});
			} else {
				const warn = detailContainer.createDiv({ cls: "pnx-modal-preview" });
				warn.createEl("div", {
					cls: "pnx-modal-preview-label",
					text: "Overwrite notice:",
				});
				warn.createEl("div", {
					text: "Previous PDFNexus annotations inside this PDF will be replaced idempotently; annotations created in other PDF apps are preserved. Editing or deleting embedded PDFNexus annotations in PDFNexus will automatically keep them in sync inside this PDF.",
				});
			}
			if (exportBtn) {
				exportBtn.className = this.mode === "overwrite" ? "mod-warning" : "mod-cta";
				exportBtn.setText(this.mode === "overwrite" ? "Overwrite PDF" : "Export copy");
			}
		};

		new Setting(contentEl)
			.setName("Export target")
			.setDesc("Save a separate annotated copy or write directly back to the original PDF.")
			.addDropdown((dropdown) => {
				dropdown.addOption("copy", "Save as annotated copy (recommended)");
				dropdown.addOption("overwrite", "Overwrite original PDF");
				dropdown.setValue(this.mode);
				dropdown.onChange((val) => {
					this.mode = val === "overwrite" ? "overwrite" : "copy";
					renderModeDetail();
				});
			});

		contentEl.appendChild(detailContainer);

		new Setting(contentEl)
			.setName("Include comments as PDF notes")
			.setDesc("Attach your PDFNexus comments to the exported PDF annotations.")
			.addToggle((toggle) => {
				toggle.setValue(this.includeComments);
				toggle.onChange((val) => {
					this.includeComments = val;
				});
			});

		if (this.counts.areas > 0) {
			new Setting(contentEl)
				.setName("Include area capture boxes")
				.setDesc("Export captured area excerpts as standard PDF rectangle annotations.")
				.addToggle((toggle) => {
					toggle.setValue(this.includeAreas);
					toggle.onChange((val) => {
						this.includeAreas = val;
					});
				});
		}

		new Setting(contentEl)
			.setName("Open exported PDF in Obsidian viewer")
			.setDesc("Preview the embedded PDF annotations in Obsidian's built-in PDF viewer.")
			.addToggle((toggle) => {
				toggle.setValue(this.openInNativeAfterExport);
				toggle.onChange((val) => {
					this.openInNativeAfterExport = val;
				});
			});

		const buttonRow = contentEl.createDiv({ cls: "pnx-modal-actions" });
		const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		exportBtn = buttonRow.createEl("button", {
			text: "Export copy",
			cls: "mod-cta",
		});
		exportBtn.addEventListener("click", () => {
			this.onSubmit({
				mode: this.mode,
				copyBaseName: this.copyBaseName.trim() || `${this.pdfBaseName} (annotated)`,
				includeComments: this.includeComments,
				includeAreas: this.includeAreas,
				openInNativeAfterExport: this.openInNativeAfterExport,
			});
			this.close();
		});

		renderModeDetail();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface OrphanedShardItem {
	shardKey: string;
	pdfPath: string;
	annotationCount: number;
}

export class CleanupOrphanedAnnotationsModal extends Modal {
	constructor(
		app: App,
		private readonly orphans: OrphanedShardItem[],
		private readonly relinkedCount: number,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pnx-modal");

		contentEl.createEl("h2", { text: "Clean up orphaned annotation files" });

		const totalAnnotations = this.orphans.reduce(
			(sum, item) => sum + item.annotationCount,
			0,
		);
		const summaryParts = [
			`Found ${this.orphans.length} orphaned annotation file${this.orphans.length === 1 ? "" : "s"} (${totalAnnotations} annotation${totalAnnotations === 1 ? "" : "s"}) whose source PDF no longer exists in this vault.`,
		];
		if (this.relinkedCount > 0) {
			summaryParts.push(
				`Automatically re-linked ${this.relinkedCount} moved PDF${this.relinkedCount === 1 ? "" : "s"} by fingerprint.`,
			);
		}
		contentEl.createEl("p", {
			cls: "pnx-modal-message",
			text: summaryParts.join(" "),
		});

		const listEl = contentEl.createDiv({ cls: "pnx-orphan-list" });
		for (const item of this.orphans) {
			const row = listEl.createDiv({ cls: "pnx-orphan-row" });
			row.createSpan({
				cls: "pnx-orphan-path",
				text: item.pdfPath || `${item.shardKey}.json`,
				attr: { title: item.pdfPath || `${item.shardKey}.json` },
			});
			row.createSpan({
				cls: "pnx-orphan-meta",
				text: `${item.annotationCount} annotation${item.annotationCount === 1 ? "" : "s"}`,
			});
		}

		const buttonRow = contentEl.createDiv({ cls: "pnx-modal-actions" });
		const cancelBtn = buttonRow.createEl("button", {
			cls: "pnx-modal-btn pnx-modal-btn-cancel",
			attr: { type: "button" },
		});
		const cancelIcon = cancelBtn.createSpan({
			cls: "pnx-modal-btn-icon",
			attr: { "aria-hidden": "true" },
		});
		setIcon(cancelIcon, "x");
		cancelBtn.createSpan({ text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		const deleteBtn = buttonRow.createEl("button", {
			cls: "pnx-modal-btn pnx-modal-btn-warning mod-warning",
			attr: { type: "button" },
		});
		const deleteIcon = deleteBtn.createSpan({
			cls: "pnx-modal-btn-icon",
			attr: { "aria-hidden": "true" },
		});
		setIcon(deleteIcon, "trash-2");
		deleteBtn.createSpan({
			text: `Delete ${this.orphans.length} file${this.orphans.length === 1 ? "" : "s"}`,
		});
		deleteBtn.addEventListener("click", () => {
			this.onConfirm();
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
