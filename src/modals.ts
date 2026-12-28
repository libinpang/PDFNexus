import { App, FuzzySuggestModal, Modal, Setting, TFile } from "obsidian";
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
		const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		const saveBtn = buttonRow.createEl("button", { text: "Save" });
		saveBtn.addEventListener("click", () => {
			this.onSubmit({
				comment: this.commentValue,
				color: this.colorValue,
				syncNow: false,
			});
			this.close();
		});

		if (this.canSync) {
			const syncBtn = buttonRow.createEl("button", {
				text: this.isAlreadySynced ? "Save & update note" : "Save & add to note",
				cls: "mod-cta",
			});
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
