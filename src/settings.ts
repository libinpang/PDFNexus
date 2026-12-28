import { App, PluginSettingTab, Setting } from "obsidian";
import { HIGHLIGHT_COLORS } from "./constants";
import { FolderSuggest } from "./folderSuggest";
import type PDFNexusPlugin from "./main";
import type { HighlightColorKey } from "./types";

export class PDFNexusSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: PDFNexusPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Linking and properties")
			.setHeading();

		new Setting(containerEl)
			.setName("Frontmatter property name")
			.setDesc(
				"Property created on linked notes to store the wikilink back to the PDF file.",
			)
			.addText((text) =>
				text
					.setPlaceholder("related pdf")
					.setValue(this.plugin.store.settings.sourceProperty)
					.onChange(async (value) => {
						const cleaned = value.trim() || "related pdf";
						await this.plugin.store.updateSettings({ sourceProperty: cleaned });
					}),
			);

		new Setting(containerEl)
			.setName("Default note folder")
			.setDesc(
				"Folder for newly created linked notes. Leave blank to default to the PDF's folder.",
			)
			.addText((text) => {
				new FolderSuggest(this.app, text.inputEl, (folderPath) => {
					void this.plugin.store.updateSettings({ noteFolder: folderPath });
				});
				text
					.setPlaceholder("e.g. Notes/Reading")
					.setValue(this.plugin.store.settings.noteFolder)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({ noteFolder: value.trim() });
					});
			});

		new Setting(containerEl)
			.setName("Annotations section heading")
			.setDesc(
				"Optional heading under which synced annotations are inserted. Leave blank to append directly without adding a heading.",
			)
			.addText((text) =>
				text
					.setPlaceholder("Leave blank for no heading")
					.setValue(this.plugin.store.settings.noteTemplateHeading)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							noteTemplateHeading: value.trim(),
						});
					}),
			);

		new Setting(containerEl)
			.setName("Image excerpts folder")
			.setDesc("Folder where captured PDF area screenshots are saved.")
			.addText((text) => {
				new FolderSuggest(this.app, text.inputEl, (folderPath) => {
					void this.plugin.store.updateSettings({
						assetsFolder: folderPath.trim() || "PDFNexus Assets",
					});
				});
				text
					.setPlaceholder("PDFNexus Assets")
					.setValue(this.plugin.store.settings.assetsFolder)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							assetsFolder: value.trim() || "PDFNexus Assets",
						});
					});
			});

		new Setting(containerEl)
			.setName("Include native PDF page link")
			.setDesc(
				"Add a standard [[file.pdf#page=N|p.N]] wikilink alongside the PDFNexus bidirectional jump link.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.store.settings.includeNativePageLink)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							includeNativePageLink: value,
						});
					}),
			);

		new Setting(containerEl)
			.setName("Sync and workflow")
			.setHeading();

		new Setting(containerEl)
			.setName("Auto-sync new annotations")
			.setDesc(
				"Automatically append new highlights, comments, and image excerpts to the active linked note.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.store.settings.autoSyncNewAnnotations)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							autoSyncNewAnnotations: value,
						});
					}),
			);

		new Setting(containerEl)
			.setName("Open linked notes in split pane")
			.setDesc("Open linked notes beside the PDF reader instead of replacing the current tab.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.store.settings.openLinkedNoteInSplit)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							openLinkedNoteInSplit: value,
						});
					}),
			);

		new Setting(containerEl)
			.setName("Open PDF files in PDFNexus automatically")
			.setDesc(
				"When enabled, clicking a PDF opens it in PDFNexus instead of Obsidian's default PDF viewer.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.store.settings.autoOpenPdfInNexus)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							autoOpenPdfInNexus: value,
						});
					}),
			);

		new Setting(containerEl)
			.setName("Reader defaults")
			.setHeading();

		new Setting(containerEl)
			.setName("Default highlight color")
			.addDropdown((dropdown) => {
				for (const opt of HIGHLIGHT_COLORS) {
					dropdown.addOption(opt.key, opt.label);
				}
				dropdown.setValue(this.plugin.store.settings.defaultHighlightColor);
				dropdown.onChange(async (value) => {
					await this.plugin.store.updateSettings({
						defaultHighlightColor: value as HighlightColorKey,
					});
				});
			});

		new Setting(containerEl)
			.setName("Default zoom")
			.setDesc("Initial zoom level when opening a PDF for the first time.")
			.addSlider((slider) =>
				slider
					.setLimits(0.6, 2.5, 0.05)
					.setValue(this.plugin.store.settings.defaultZoom)
					.setDynamicTooltip()
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({ defaultZoom: value });
					}),
			);

		new Setting(containerEl)
			.setName("Show sidebar by default")
			.setDesc("Display the linked notes and annotations sidebar when opening PDFNexus.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.store.settings.showSidebarByDefault)
					.onChange(async (value) => {
						await this.plugin.store.updateSettings({
							showSidebarByDefault: value,
						});
					}),
			);
	}
}
