import { normalizePath } from "obsidian";
import {
	ASSETS_LOCATION_OPTIONS,
	DEFAULT_SETTINGS,
	generateShortId,
} from "./constants";
import type {
	AnnotationKind,
	AnnotationNoteLink,
	AssetsLocationMode,
	HighlightColorKey,
	NormalizedRect,
	PDFNexusSettings,
	PdfAnnotation,
	PdfDocumentRecord,
	PersistedData,
} from "./types";

export interface StoreHost {
	loadData(): Promise<unknown>;
	saveData(data: PersistedData): Promise<void>;
}

export class PDFNexusStore {
	private data: PersistedData;
	private saveTimer: number | null = null;
	private listeners: Set<() => void> = new Set();

	constructor(private readonly host: StoreHost) {
		this.data = {
			settings: { ...DEFAULT_SETTINGS },
			documents: {},
		};
	}

	async load(): Promise<void> {
		const raw = await this.host.loadData();
		if (raw && typeof raw === "object") {
			const record = raw as Partial<PersistedData>;
			const mergedSettings: PDFNexusSettings = {
				...DEFAULT_SETTINGS,
				...(record.settings ?? {}),
			};
			const validModes = new Set<AssetsLocationMode>(
				ASSETS_LOCATION_OPTIONS.map((opt) => opt.key),
			);
			if (!validModes.has(mergedSettings.assetsLocationMode)) {
				mergedSettings.assetsLocationMode = DEFAULT_SETTINGS.assetsLocationMode;
			}
			this.data = {
				settings: mergedSettings,
				documents: this.normalizeDocuments(record.documents),
			};
		}
	}

	private normalizeDocuments(
		docs?: Record<string, PdfDocumentRecord>,
	): Record<string, PdfDocumentRecord> {
		const result: Record<string, PdfDocumentRecord> = {};
		if (!docs || typeof docs !== "object") {
			return result;
		}
		for (const [key, value] of Object.entries(docs)) {
			if (!value || typeof value !== "object") continue;
			const normKey = normalizePath(key);
			result[normKey] = {
				pdfPath: normKey,
				lastOpenedPage: value.lastOpenedPage,
				lastZoom: value.lastZoom,
				lastNotePath: value.lastNotePath ? normalizePath(value.lastNotePath) : undefined,
				annotations: Array.isArray(value.annotations)
					? value.annotations.map((ann) => ({
							...ann,
							pdfPath: normKey,
							noteLinks: Array.isArray(ann.noteLinks)
								? ann.noteLinks.map((link) => ({
										...link,
										notePath: normalizePath(link.notePath),
									}))
								: [],
						}))
					: [],
			};
		}
		return result;
	}

	get settings(): PDFNexusSettings {
		return this.data.settings;
	}

	async updateSettings(patch: Partial<PDFNexusSettings>): Promise<void> {
		this.data.settings = {
			...this.data.settings,
			...patch,
		};
		await this.saveNow();
		this.emit();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private emit(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	scheduleSave(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
		}
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.host.saveData(this.data);
		}, 250);
	}

	async saveNow(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.host.saveData(this.data);
	}

	getDocument(pdfPath: string): PdfDocumentRecord | undefined {
		return this.data.documents[normalizePath(pdfPath)];
	}

	ensureDocument(pdfPath: string): PdfDocumentRecord {
		const norm = normalizePath(pdfPath);
		let doc = this.data.documents[norm];
		if (!doc) {
			doc = {
				pdfPath: norm,
				annotations: [],
			};
			this.data.documents[norm] = doc;
		}
		return doc;
	}

	getAnnotations(pdfPath: string): PdfAnnotation[] {
		const doc = this.getDocument(pdfPath);
		if (!doc) return [];
		return [...doc.annotations].sort((a, b) => {
			if (a.page !== b.page) return a.page - b.page;
			const ay = a.rects[0]?.y ?? 0;
			const by = b.rects[0]?.y ?? 0;
			if (Math.abs(ay - by) > 0.005) return ay - by;
			return a.createdAt - b.createdAt;
		});
	}

	getAnnotation(pdfPath: string, annotationId: string): PdfAnnotation | undefined {
		const doc = this.getDocument(pdfPath);
		return doc?.annotations.find((a) => a.id === annotationId);
	}

	getAnnotationsForPage(pdfPath: string, page: number): PdfAnnotation[] {
		return this.getAnnotations(pdfPath).filter((a) => a.page === page);
	}

	getUnsyncedAnnotations(pdfPath: string, notePath?: string): PdfAnnotation[] {
		const anns = this.getAnnotations(pdfPath);
		if (!notePath) {
			return anns.filter((a) => a.noteLinks.length === 0);
		}
		const normNote = normalizePath(notePath);
		return anns.filter((a) => !a.noteLinks.some((link) => link.notePath === normNote));
	}

	addAnnotation(params: {
		pdfPath: string;
		page: number;
		kind: AnnotationKind;
		color: HighlightColorKey;
		text: string;
		comment?: string;
		imagePath?: string;
		rects: NormalizedRect[];
	}): PdfAnnotation {
		const doc = this.ensureDocument(params.pdfPath);
		const now = Date.now();
		const annotation: PdfAnnotation = {
			id: generateShortId(),
			pdfPath: doc.pdfPath,
			page: params.page,
			kind: params.kind,
			color: params.color,
			text: params.text.trim(),
			comment: (params.comment ?? "").trim(),
			imagePath: params.imagePath ? normalizePath(params.imagePath) : undefined,
			rects: params.rects,
			createdAt: now,
			updatedAt: now,
			noteLinks: [],
		};
		doc.annotations.push(annotation);
		this.scheduleSave();
		this.emit();
		return annotation;
	}

	updateAnnotation(
		pdfPath: string,
		annotationId: string,
		patch: Partial<Pick<PdfAnnotation, "comment" | "color" | "text" | "kind">>,
	): PdfAnnotation | undefined {
		const ann = this.getAnnotation(pdfPath, annotationId);
		if (!ann) return undefined;
		if (patch.comment !== undefined) ann.comment = patch.comment.trim();
		if (patch.color !== undefined) ann.color = patch.color;
		if (patch.text !== undefined) ann.text = patch.text.trim();
		if (patch.kind !== undefined) ann.kind = patch.kind;
		ann.updatedAt = Date.now();
		this.scheduleSave();
		this.emit();
		return ann;
	}

	recordNoteLink(
		pdfPath: string,
		annotationId: string,
		notePath: string,
		blockId: string,
	): AnnotationNoteLink | undefined {
		const ann = this.getAnnotation(pdfPath, annotationId);
		if (!ann) return undefined;
		const normNote = normalizePath(notePath);
		const existing = ann.noteLinks.find((l) => l.notePath === normNote);
		if (existing) {
			existing.blockId = blockId;
			existing.syncedAt = Date.now();
			this.scheduleSave();
			this.emit();
			return existing;
		}
		const link: AnnotationNoteLink = {
			notePath: normNote,
			blockId,
			syncedAt: Date.now(),
		};
		ann.noteLinks.push(link);
		this.scheduleSave();
		this.emit();
		return link;
	}

	deleteAnnotation(pdfPath: string, annotationId: string): PdfAnnotation | undefined {
		const doc = this.getDocument(pdfPath);
		if (!doc) return undefined;
		const index = doc.annotations.findIndex((a) => a.id === annotationId);
		if (index === -1) return undefined;
		const [removed] = doc.annotations.splice(index, 1);
		this.scheduleSave();
		this.emit();
		return removed;
	}

	batchUpdateColor(pdfPath: string, ids: string[], color: HighlightColorKey): number {
		const doc = this.getDocument(pdfPath);
		if (!doc || ids.length === 0) return 0;
		const idSet = new Set(ids);
		const now = Date.now();
		let count = 0;
		for (const ann of doc.annotations) {
			if (!idSet.has(ann.id)) continue;
			if (ann.color !== color) {
				ann.color = color;
				ann.updatedAt = now;
				count += 1;
			}
		}
		if (count > 0) {
			this.scheduleSave();
			this.emit();
		}
		return count;
	}

	batchDeleteAnnotations(pdfPath: string, ids: string[]): number {
		const doc = this.getDocument(pdfPath);
		if (!doc || ids.length === 0) return 0;
		const idSet = new Set(ids);
		const before = doc.annotations.length;
		doc.annotations = doc.annotations.filter((ann) => !idSet.has(ann.id));
		const removed = before - doc.annotations.length;
		if (removed > 0) {
			this.scheduleSave();
			this.emit();
		}
		return removed;
	}

	setDocumentState(
		pdfPath: string,
		patch: Partial<Pick<PdfDocumentRecord, "lastOpenedPage" | "lastZoom" | "lastNotePath">>,
	): void {
		const doc = this.ensureDocument(pdfPath);
		if (patch.lastOpenedPage !== undefined) doc.lastOpenedPage = patch.lastOpenedPage;
		if (patch.lastZoom !== undefined) doc.lastZoom = patch.lastZoom;
		if (patch.lastNotePath !== undefined) {
			doc.lastNotePath = patch.lastNotePath ? normalizePath(patch.lastNotePath) : undefined;
		}
		this.scheduleSave();
	}

	handleRename(oldPath: string, newPath: string): boolean {
		const oldNorm = normalizePath(oldPath);
		const newNorm = normalizePath(newPath);
		let changed = false;

		if (this.data.documents[oldNorm]) {
			const record = this.data.documents[oldNorm];
			delete this.data.documents[oldNorm];
			record.pdfPath = newNorm;
			for (const ann of record.annotations) {
				ann.pdfPath = newNorm;
			}
			this.data.documents[newNorm] = record;
			changed = true;
		}

		for (const doc of Object.values(this.data.documents)) {
			if (doc.lastNotePath === oldNorm) {
				doc.lastNotePath = newNorm;
				changed = true;
			}
			for (const ann of doc.annotations) {
				if (ann.imagePath === oldNorm) {
					ann.imagePath = newNorm;
					changed = true;
				}
				for (const link of ann.noteLinks) {
					if (link.notePath === oldNorm) {
						link.notePath = newNorm;
						changed = true;
					}
				}
			}
		}

		if (changed) {
			this.scheduleSave();
			this.emit();
		}
		return changed;
	}

	handleDelete(deletedPath: string): boolean {
		const norm = normalizePath(deletedPath);
		let changed = false;

		if (this.data.documents[norm]) {
			delete this.data.documents[norm];
			changed = true;
		}

		for (const doc of Object.values(this.data.documents)) {
			if (doc.lastNotePath === norm) {
				doc.lastNotePath = undefined;
				changed = true;
			}
			for (const ann of doc.annotations) {
				const before = ann.noteLinks.length;
				ann.noteLinks = ann.noteLinks.filter((link) => link.notePath !== norm);
				if (ann.noteLinks.length !== before) {
					changed = true;
				}
			}
		}

		if (changed) {
			this.scheduleSave();
			this.emit();
		}
		return changed;
	}

	dispose(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.host.saveData(this.data);
		}
		this.listeners.clear();
	}
}
