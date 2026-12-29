import { App, MarkdownView, Notice, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import { COLOR_MAP, PROTOCOL_ACTION, getBlockId } from "./constants";
import type { PDFNexusStore } from "./store";
import type { PDFNexusSettings, PdfAnnotation } from "./types";

const WIKILINK_REGEX = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/;

export function sanitizeFileName(name: string): string {
	return name
		.replace(/[\\/:*?"<>|]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function extractWikilinkTarget(raw: string): string | null {
	const trimmed = raw.trim();
	const match = trimmed.match(WIKILINK_REGEX);
	if (match && match[1]) {
		return match[1].trim();
	}
	return null;
}

function stripLinkDecorators(raw: string): string {
	const trimmed = raw.trim();
	const wikilink = extractWikilinkTarget(trimmed);
	const inner = wikilink ?? trimmed;
	const withoutAlias = inner.split("|")[0] ?? inner;
	const withoutSubpath = withoutAlias.split("#")[0] ?? withoutAlias;
	return withoutSubpath.trim();
}

/**
 * Recursively extracts all link target strings from a frontmatter property value.
 * Handles quoted wikilinks ("[[pang2024.pdf]]"), unquoted YAML wikilinks (which
 * YAML parsers turn into nested arrays [["pang2024.pdf"]]), YAML lists, and plain paths.
 */
export function extractLinkTargets(rawValue: unknown): string[] {
	if (typeof rawValue === "string") {
		const cleaned = stripLinkDecorators(rawValue);
		return cleaned ? [cleaned] : [];
	}
	if (Array.isArray(rawValue)) {
		const results: string[] = [];
		for (const item of rawValue) {
			results.push(...extractLinkTargets(item));
		}
		return results;
	}
	return [];
}

function getPropertyLinkCandidates(
	cache: ReturnType<App["metadataCache"]["getFileCache"]>,
	propKey: string,
): string[] {
	const candidates: string[] = [];
	const fm = cache?.frontmatter;
	if (fm && propKey in fm) {
		candidates.push(...extractLinkTargets(fm[propKey]));
	}
	// Also inspect Obsidian's parsed frontmatterLinks (handles lists like "related pdf.0").
	const fmLinks = cache?.frontmatterLinks;
	if (Array.isArray(fmLinks)) {
		const prefix = `${propKey}.`;
		for (const entry of fmLinks) {
			if (entry.key === propKey || entry.key.startsWith(prefix)) {
				const cleaned = stripLinkDecorators(entry.link);
				if (cleaned) candidates.push(cleaned);
			}
		}
	}
	return Array.from(new Set(candidates));
}

export function resolvePdfFileFromLink(
	app: App,
	linkTarget: string,
	notePath: string,
): TFile | null {
	const cleaned = stripLinkDecorators(linkTarget);
	if (!cleaned) return null;

	const dest = app.metadataCache.getFirstLinkpathDest(cleaned, notePath);
	if (dest instanceof TFile && dest.extension.toLowerCase() === "pdf") {
		return dest;
	}

	const normTarget = normalizePath(cleaned);
	const exact = app.vault.getAbstractFileByPath(normTarget);
	if (exact instanceof TFile && exact.extension.toLowerCase() === "pdf") {
		return exact;
	}

	const lowerTarget = normTarget.toLowerCase();
	const isShortName = !normTarget.includes("/");
	const pdfFiles = app.vault
		.getFiles()
		.filter((file) => file.extension.toLowerCase() === "pdf");

	for (const pdf of pdfFiles) {
		const normPdf = normalizePath(pdf.path).toLowerCase();
		if (normPdf === lowerTarget || normPdf === `${lowerTarget}.pdf`) {
			return pdf;
		}
		if (
			isShortName &&
			(pdf.name.toLowerCase() === lowerTarget ||
				pdf.basename.toLowerCase() === lowerTarget)
		) {
			return pdf;
		}
	}

	return null;
}

export function formatWikilink(app: App, file: TFile, sourcePath = ""): string {
	const linktext = app.metadataCache.fileToLinktext(file, sourcePath);
	return `[[${linktext}]]`;
}

export function buildPdfDeepLink(
	app: App,
	pdfPath: string,
	page: number,
	annotationId: string,
	fingerprint?: string,
): string {
	const vaultName = app.vault.getName();
	const params = new URLSearchParams({
		vault: vaultName,
		file: normalizePath(pdfPath),
		page: String(page),
		ann: annotationId,
	});
	if (fingerprint?.trim()) {
		params.set("fp", fingerprint.trim());
	}
	return `obsidian://${PROTOCOL_ACTION}?${params.toString()}`;
}

export function findLinkedNotes(app: App, pdfFile: TFile, sourceProperty: string): TFile[] {
	const targetPath = normalizePath(pdfFile.path);
	const propKey = sourceProperty.trim();
	if (!propKey) return [];

	const matched: TFile[] = [];
	const markdownFiles = app.vault.getMarkdownFiles();

	for (const mdFile of markdownFiles) {
		const cache = app.metadataCache.getFileCache(mdFile);
		const candidates = getPropertyLinkCandidates(cache, propKey);
		if (candidates.length === 0) continue;

		if (
			candidates.some((linkTarget) =>
				doesLinkMatchPdf(app, linkTarget, mdFile.path, pdfFile, targetPath),
			)
		) {
			matched.push(mdFile);
		}
	}

	return matched.sort((a, b) => b.stat.mtime - a.stat.mtime);
}

export function findSourcePdfFromNoteFrontmatter(
	app: App,
	noteFile: TFile,
	sourceProperty: string,
): TFile | null {
	const propKey = sourceProperty.trim();
	if (!propKey) return null;
	const cache = app.metadataCache.getFileCache(noteFile);
	const candidates = getPropertyLinkCandidates(cache, propKey);
	for (const target of candidates) {
		const resolved = resolvePdfFileFromLink(app, target, noteFile.path);
		if (resolved) return resolved;
	}
	return null;
}

function doesLinkMatchPdf(
	app: App,
	linkTarget: string,
	notePath: string,
	pdfFile: TFile,
	targetPdfPath: string,
): boolean {
	const cleaned = stripLinkDecorators(linkTarget);
	if (!cleaned) return false;

	const dest = app.metadataCache.getFirstLinkpathDest(cleaned, notePath);
	if (dest && normalizePath(dest.path) === targetPdfPath) {
		return true;
	}

	const normTarget = normalizePath(cleaned);
	const lowerTarget = normTarget.toLowerCase();
	const lowerTargetPdf = targetPdfPath.toLowerCase();
	if (normTarget === targetPdfPath || lowerTarget === lowerTargetPdf) {
		return true;
	}

	// Short wikilinks like [[pang2024.pdf]] or [[pang2024]] without a folder prefix.
	if (!normTarget.includes("/")) {
		const lowerName = pdfFile.name.toLowerCase();
		const lowerBase = pdfFile.basename.toLowerCase();
		if (lowerTarget === lowerName || lowerTarget === lowerBase) {
			return true;
		}
	}

	return false;
}

function matchesPdfPropertyValue(
	app: App,
	rawValue: unknown,
	notePath: string,
	pdfFile: TFile,
	targetPdfPath: string,
): boolean {
	const targets = extractLinkTargets(rawValue);
	return targets.some((target) =>
		doesLinkMatchPdf(app, target, notePath, pdfFile, targetPdfPath),
	);
}

export async function ensureFolderExists(app: App, folderPath: string): Promise<string> {
	const cleaned = normalizePath(folderPath.trim());
	if (!cleaned || cleaned === "/" || cleaned === ".") {
		return "";
	}
	const parts = cleaned.split("/").filter(Boolean);
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing) {
			await app.vault.createFolder(current);
		}
	}
	return cleaned;
}

export async function linkNoteToPdfFrontmatter(
	app: App,
	noteFile: TFile,
	pdfFile: TFile,
	sourceProperty: string,
): Promise<void> {
	const propKey = sourceProperty.trim();
	if (!propKey) return;

	const targetPath = normalizePath(pdfFile.path);
	const wikilink = formatWikilink(app, pdfFile, noteFile.path);

	await app.fileManager.processFrontMatter(noteFile, (fm: Record<string, unknown>) => {
		const existing = fm[propKey];
		if (!existing) {
			fm[propKey] = wikilink;
			return;
		}
		if (matchesPdfPropertyValue(app, existing, noteFile.path, pdfFile, targetPath)) {
			return;
		}
		if (typeof existing === "string") {
			fm[propKey] = [existing, wikilink];
		} else if (Array.isArray(existing)) {
			existing.push(wikilink);
		} else {
			fm[propKey] = wikilink;
		}
	});
}

export async function unlinkNoteFromPdfFrontmatter(
	app: App,
	noteFile: TFile,
	pdfFile: TFile,
	sourceProperty: string,
): Promise<void> {
	const propKey = sourceProperty.trim();
	if (!propKey) return;

	const targetPath = normalizePath(pdfFile.path);

	await app.fileManager.processFrontMatter(noteFile, (fm: Record<string, unknown>) => {
		const existing = fm[propKey];
		if (!existing) return;
		if (typeof existing === "string") {
			if (matchesPdfPropertyValue(app, existing, noteFile.path, pdfFile, targetPath)) {
				delete fm[propKey];
			}
		} else if (Array.isArray(existing)) {
			const remaining = existing.filter(
				(item) => !matchesPdfPropertyValue(app, item, noteFile.path, pdfFile, targetPath),
			);
			if (remaining.length === 0) {
				delete fm[propKey];
			} else if (remaining.length === 1) {
				fm[propKey] = remaining[0];
			} else {
				fm[propKey] = remaining;
			}
		}
	});
}

export async function createLinkedNote(
	app: App,
	pdfFile: TFile,
	title: string,
	folder: string,
	settings: PDFNexusSettings,
): Promise<TFile> {
	const safeTitle = sanitizeFileName(title) || sanitizeFileName(pdfFile.basename) || "PDF Notes";
	const targetFolder = await ensureFolderExists(app, folder);

	let candidatePath = normalizePath(
		targetFolder ? `${targetFolder}/${safeTitle}.md` : `${safeTitle}.md`,
	);
	let counter = 2;
	while (app.vault.getAbstractFileByPath(candidatePath)) {
		candidatePath = normalizePath(
			targetFolder
				? `${targetFolder}/${safeTitle} ${counter}.md`
				: `${safeTitle} ${counter}.md`,
		);
		counter += 1;
	}

	const file = await app.vault.create(candidatePath, "");
	await linkNoteToPdfFrontmatter(app, file, pdfFile, settings.sourceProperty);
	return file;
}

export function normalizeSubfolderPath(raw: string): string {
	const cleaned = raw
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\.\/+/, "")
		.replace(/^\/+|\/+$/g, "");
	const segments = cleaned
		.split("/")
		.map((seg) => seg.trim())
		.filter((seg) => seg && seg !== "." && seg !== "..");
	return segments.join("/");
}

function getParentFolderPath(file: TFile | null | undefined): string {
	const parentPath = file?.parent?.path ?? "";
	return !parentPath || parentPath === "/" ? "" : normalizePath(parentPath);
}

export function resolveAssetsFolder(
	pdfFile: TFile,
	settings: PDFNexusSettings,
	linkedNoteFile?: TFile | null,
): string {
	const subfolder = normalizeSubfolderPath(settings.assetsSubfolder) || "assets";
	switch (settings.assetsLocationMode) {
		case "pdf-folder":
			return getParentFolderPath(pdfFile);
		case "pdf-subfolder": {
			const parent = getParentFolderPath(pdfFile);
			return parent ? normalizePath(`${parent}/${subfolder}`) : subfolder;
		}
		case "note-folder":
			return getParentFolderPath(linkedNoteFile ?? pdfFile);
		case "note-subfolder": {
			const parent = getParentFolderPath(linkedNoteFile ?? pdfFile);
			return parent ? normalizePath(`${parent}/${subfolder}`) : subfolder;
		}
		case "folder":
		case "obsidian":
		default:
			return settings.assetsFolder.trim() || "PDFNexus Assets";
	}
}

export async function saveAnnotationImage(
	app: App,
	pdfFile: TFile,
	page: number,
	annotationId: string,
	pngData: ArrayBuffer,
	settings: PDFNexusSettings,
	linkedNoteFile?: TFile | null,
): Promise<TFile> {
	const base = sanitizeFileName(pdfFile.basename).slice(0, 40) || "pdf";
	const fileName = `${base}-p${page}-${annotationId}.png`;

	if (
		settings.assetsLocationMode === "obsidian" &&
		typeof app.fileManager.getAvailablePathForAttachment === "function"
	) {
		const sourcePath = linkedNoteFile?.path ?? pdfFile.path;
		const targetPath = normalizePath(
			await app.fileManager.getAvailablePathForAttachment(fileName, sourcePath),
		);
		const existing = app.vault.getAbstractFileByPath(targetPath);
		if (existing instanceof TFile) {
			await app.vault.modifyBinary(existing, pngData);
			return existing;
		}
		return await app.vault.createBinary(targetPath, pngData);
	}

	const assetsFolder = resolveAssetsFolder(pdfFile, settings, linkedNoteFile);
	const folder = await ensureFolderExists(app, assetsFolder);
	const targetPath = normalizePath(folder ? `${folder}/${fileName}` : fileName);
	const existing = app.vault.getAbstractFileByPath(targetPath);
	if (existing instanceof TFile) {
		await app.vault.modifyBinary(existing, pngData);
		return existing;
	}
	return await app.vault.createBinary(targetPath, pngData);
}

export function formatAnnotationMarkdown(
	app: App,
	pdfFile: TFile,
	noteFile: TFile,
	annotation: PdfAnnotation,
	settings: PDFNexusSettings,
	blockId: string,
	fingerprint?: string,
): string {
	const colorInfo = COLOR_MAP[annotation.color];
	const deepLink = buildPdfDeepLink(
		app,
		pdfFile.path,
		annotation.page,
		annotation.id,
		fingerprint,
	);
	const pdfLinktext = app.metadataCache.fileToLinktext(pdfFile, noteFile.path);
	const nativePageLink = `[[${pdfLinktext}#page=${annotation.page}|p.${annotation.page}]]`;

	const linkParts: string[] = [];
	if (settings.includeNativePageLink) {
		linkParts.push(nativePageLink);
	}
	linkParts.push(`[↗ PDFNexus](${deepLink})`);

	let calloutType = "quote";
	let label = `Highlight · ${colorInfo.label} · p.${annotation.page}`;
	if (annotation.kind === "underline") {
		calloutType = "note";
		label = `Underline · ${colorInfo.label} · p.${annotation.page}`;
	} else if (annotation.kind === "area") {
		calloutType = "example";
		label = `Image excerpt · p.${annotation.page}`;
	}

	const lines: string[] = [`> [!${calloutType}]+ ${label}`];

	if (annotation.kind === "area" && annotation.imagePath) {
		const imageFile = app.vault.getAbstractFileByPath(annotation.imagePath);
		const imgLink =
			imageFile instanceof TFile
				? app.metadataCache.fileToLinktext(imageFile, noteFile.path)
				: annotation.imagePath;
		lines.push(`> ![[${imgLink}]]`);
	}

	if (annotation.text) {
		const quotedLines = annotation.text.split(/\r?\n/);
		if (annotation.kind === "area") {
			lines.push(">");
		}
		for (const qLine of quotedLines) {
			lines.push(qLine ? `> ${qLine}` : ">");
		}
	}

	if (annotation.comment) {
		lines.push(">");
		const commentLines = annotation.comment.split(/\r?\n/);
		lines.push(`> **Note:** ${commentLines[0] ?? ""}`);
		for (let i = 1; i < commentLines.length; i++) {
			lines.push(`> ${commentLines[i] ?? ""}`);
		}
	}

	lines.push(">");
	lines.push(`> ${linkParts.join(" · ")} ^${blockId}`);

	return lines.join("\n");
}

function findHeadingInsertIndex(lines: string[], heading: string): number {
	const target = heading.trim();
	if (!target) return lines.length;

	const headingMatch = target.match(/^(#{1,6})\s+(.+)$/);
	const targetLevel = headingMatch?.[1]?.length ?? 2;
	const targetText = (headingMatch?.[2] ?? target).trim().toLowerCase();

	let foundIdx = -1;
	for (let i = 0; i < lines.length; i++) {
		const line = (lines[i] ?? "").trim();
		const m = line.match(/^(#{1,6})\s+(.+)$/);
		if (!m) continue;
		const level = m[1]?.length ?? 0;
		const text = (m[2] ?? "").trim().toLowerCase();
		if (foundIdx === -1) {
			if (text === targetText) {
				foundIdx = i;
			}
		} else if (level <= targetLevel) {
			return i;
		}
	}

	if (foundIdx !== -1) {
		return lines.length;
	}
	return -1;
}

function findBlockRange(lines: string[], blockId: string): { start: number; end: number } | null {
	const marker = `^${blockId}`;
	let matchIdx = -1;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const trimmed = line.trimEnd();
		if (trimmed.endsWith(marker) && (trimmed === marker || trimmed.endsWith(` ${marker}`))) {
			matchIdx = i;
			break;
		}
	}
	if (matchIdx === -1) return null;

	const isQuoteLine = (line: string): boolean => line.trimStart().startsWith(">");
	if (isQuoteLine(lines[matchIdx] ?? "")) {
		let start = matchIdx;
		while (start > 0 && isQuoteLine(lines[start - 1] ?? "")) {
			start -= 1;
		}
		let end = matchIdx;
		while (end + 1 < lines.length && isQuoteLine(lines[end + 1] ?? "")) {
			end += 1;
		}
		return { start, end };
	}

	return { start: matchIdx, end: matchIdx };
}

export function hasAnnotationBlockInText(content: string, blockId: string): boolean {
	if (!blockId) return false;
	const marker = `^${blockId}`;
	if (!content.includes(marker)) return false;
	return findBlockRange(content.split(/\r?\n/), blockId) !== null;
}

export async function reconcileDocumentNoteLinks(
	app: App,
	store: PDFNexusStore,
	pdfPath: string,
	fingerprint?: string,
): Promise<number> {
	const doc = store.getDocument(pdfPath, fingerprint);
	if (!doc || doc.annotations.length === 0) return 0;

	const noteToBlocks = new Map<string, Set<string>>();
	for (const ann of doc.annotations) {
		for (const link of ann.noteLinks) {
			const set = noteToBlocks.get(link.notePath) ?? new Set<string>();
			set.add(link.blockId);
			noteToBlocks.set(link.notePath, set);
		}
	}

	let totalPruned = 0;
	for (const [notePath, blockIds] of noteToBlocks.entries()) {
		const abstract = app.vault.getAbstractFileByPath(normalizePath(notePath));
		if (!(abstract instanceof TFile)) {
			totalPruned += store.pruneMissingBlocksForNote(notePath, () => false, 0);
			continue;
		}

		const cache = app.metadataCache.getFileCache(abstract);
		const cachedBlocks = cache?.blocks;
		let needsContentCheck = false;
		for (const blockId of blockIds) {
			if (!cachedBlocks || !(blockId.toLowerCase() in cachedBlocks)) {
				needsContentCheck = true;
				break;
			}
		}

		if (!needsContentCheck) continue;

		try {
			const content = await app.vault.cachedRead(abstract);
			totalPruned += store.pruneMissingBlocksForNote(
				notePath,
				(blockId) =>
					Boolean(cachedBlocks && blockId.toLowerCase() in cachedBlocks) ||
					hasAnnotationBlockInText(content, blockId),
				0,
			);
		} catch (error) {
			console.error(`PDFNexus failed to verify blocks in ${notePath}:`, error);
		}
	}

	return totalPruned;
}

export async function syncAnnotationToNote(
	app: App,
	pdfFile: TFile,
	noteFile: TFile,
	annotation: PdfAnnotation,
	settings: PDFNexusSettings,
	existingBlockId?: string,
	fingerprint?: string,
): Promise<string> {
	const blockId = existingBlockId ?? getBlockId(annotation.id);
	const formattedBlock = formatAnnotationMarkdown(
		app,
		pdfFile,
		noteFile,
		annotation,
		settings,
		blockId,
		fingerprint,
	);
	const blockLines = formattedBlock.split("\n");

	await app.vault.process(noteFile, (content) => {
		const lines = content.split("\n");
		const existingRange = findBlockRange(lines, blockId);
		if (existingRange) {
			lines.splice(
				existingRange.start,
				existingRange.end - existingRange.start + 1,
				...blockLines,
			);
			return lines.join("\n");
		}

		const heading = settings.noteTemplateHeading.trim();
		const insertIdx = findHeadingInsertIndex(lines, heading);

		if (insertIdx === -1 && heading) {
			const trimmed = content.trimEnd();
			const prefix = trimmed ? `${trimmed}\n\n${heading}\n\n` : `${heading}\n\n`;
			return `${prefix}${formattedBlock}\n`;
		}

		const targetIdx = insertIdx === -1 ? lines.length : insertIdx;
		let beforeEnd = targetIdx;
		while (beforeEnd > 0 && (lines[beforeEnd - 1] ?? "").trim() === "") {
			beforeEnd -= 1;
		}

		const before = lines.slice(0, beforeEnd);
		const after = lines.slice(targetIdx);
		const parts: string[] = [];

		if (before.length > 0) {
			parts.push(before.join("\n"), "", formattedBlock);
		} else {
			parts.push(formattedBlock);
		}

		if (after.length > 0) {
			while (after.length > 0 && (after[0] ?? "").trim() === "") {
				after.shift();
			}
			if (after.length > 0) {
				parts.push("", after.join("\n"));
			}
		}

		return `${parts.join("\n")}\n`;
	});

	return blockId;
}

export async function openNoteAtAnnotation(
	app: App,
	notePath: string,
	blockId: string,
	sourcePath: string,
	openInSplit: boolean,
): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
	if (!(file instanceof TFile)) {
		new Notice(`Linked note not found: ${notePath}`);
		return false;
	}

	let targetLeaf: WorkspaceLeaf | null = null;
	app.workspace.iterateAllLeaves((leaf) => {
		if (!targetLeaf && leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) {
			targetLeaf = leaf;
		}
	});

	if (!targetLeaf) {
		targetLeaf = openInSplit
			? app.workspace.getLeaf("split", "vertical")
			: app.workspace.getLeaf(false);
		await targetLeaf.openFile(file, { active: true });
	} else {
		app.workspace.setActiveLeaf(targetLeaf, { focus: true });
	}

	if (!blockId) return true;

	await app.workspace.openLinkText(`${file.path}#^${blockId}`, sourcePath, false, {
		active: true,
	});

	// Ensure the editor cursor and viewport jump directly to the block in Source/Live Preview mode.
	const view = targetLeaf.view;
	if (view instanceof MarkdownView && view.getMode() === "source") {
		const content = await app.vault.cachedRead(file);
		const lines = content.split("\n");
		const range = findBlockRange(lines, blockId);
		if (range) {
			const editor = view.editor;
			editor.setCursor({ line: range.start, ch: 0 });
			editor.scrollIntoView(
				{ from: { line: range.start, ch: 0 }, to: { line: range.end, ch: 0 } },
				true,
			);
		}
	}

	return true;
}

export async function openLinkedNote(
	app: App,
	noteFile: TFile,
	openInSplit: boolean,
): Promise<WorkspaceLeaf> {
	let targetLeaf: WorkspaceLeaf | null = null;
	app.workspace.iterateAllLeaves((leaf) => {
		if (!targetLeaf && leaf.view instanceof MarkdownView && leaf.view.file?.path === noteFile.path) {
			targetLeaf = leaf;
		}
	});
	if (!targetLeaf) {
		targetLeaf = openInSplit
			? app.workspace.getLeaf("split", "vertical")
			: app.workspace.getLeaf(false);
		await targetLeaf.openFile(noteFile, { active: true });
	} else {
		app.workspace.setActiveLeaf(targetLeaf, { focus: true });
	}
	return targetLeaf;
}
