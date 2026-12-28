import { AbstractInputSuggest, App, TFolder } from "obsidian";

export class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(
		app: App,
		private readonly textInputEl: HTMLInputElement,
		private readonly onChoose?: (folderPath: string) => void,
	) {
		super(app, textInputEl);
		this.limit = 50;
	}

	protected getSuggestions(query: string): TFolder[] {
		const lower = query.trim().toLowerCase();
		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((file): file is TFolder => file instanceof TFolder && file.path !== "/");

		const matched = lower
			? folders.filter((folder) => folder.path.toLowerCase().includes(lower))
			: folders;

		return matched.sort((a, b) => {
			if (lower) {
				const aStarts = a.path.toLowerCase().startsWith(lower);
				const bStarts = b.path.toLowerCase().startsWith(lower);
				if (aStarts !== bStarts) return aStarts ? -1 : 1;
			}
			return a.path.localeCompare(b.path);
		});
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		this.textInputEl.dispatchEvent(new Event("input", { bubbles: true }));
		this.onChoose?.(folder.path);
		this.close();
	}
}
