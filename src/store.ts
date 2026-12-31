import { App, PluginManifest, normalizePath } from "obsidian";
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

const SETTINGS_SCHEMA_VERSION = 2;

export interface StoreHost {
	app: App;
	manifest: PluginManifest;
	loadData(): Promise<unknown>;
	saveData(data: PersistedData): Promise<void>;
}

function roundCoord(value: number): number {
	return Math.round(value * 100000) / 100000;
}

export function normalizeRect(rect: NormalizedRect): NormalizedRect {
	return {
		x: roundCoord(rect.x),
		y: roundCoord(rect.y),
		w: roundCoord(rect.w),
		h: roundCoord(rect.h),
	};
}

export function sanitizeShardKey(fingerprint: string): string {
	const cleaned = fingerprint
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]/g, "_");
	return cleaned || "unknown";
}

function legacyShardKey(pdfPath: string): string {
	const norm = normalizePath(pdfPath);
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193;
	for (let i = 0; i < norm.length; i++) {
		const code = norm.charCodeAt(i);
		h1 ^= code;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= code + i;
		h2 = Math.imul(h2, 0x85ebca6b);
	}
	const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
	const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
	return `legacy-${hex1}${hex2}`;
}

export class PDFNexusStore {
	private settingsData: PDFNexusSettings = { ...DEFAULT_SETTINGS };
	private shards: Map<string, PdfDocumentRecord> = new Map();
	private fingerprintIndex: Map<string, string> = new Map();
	private pathIndex: Map<string, string> = new Map();
	private annotationIndex: Map<string, string> = new Map();
	private notePathIndex: Map<string, Set<string>> = new Map();

	private dirtyShards: Set<string> = new Set();
	private deletedShards: Set<string> = new Set();
	private shardSaveTimer: number | null = null;
	private shardFlushChain: Promise<void> = Promise.resolve();
	private listeners: Set<() => void> = new Set();

	constructor(private readonly host: StoreHost) {}

	getAnnotationsDir(): string {
		const pluginDir =
			this.host.manifest.dir ??
			`${this.host.app.vault.configDir}/plugins/${this.host.manifest.id}`;
		return normalizePath(`${pluginDir}/annotations`);
	}

	private getShardPath(shardKey: string): string {
		return normalizePath(`${this.getAnnotationsDir()}/${shardKey}.json`);
	}

	async load(): Promise<void> {
		const raw = await this.host.loadData();
		let legacyDocuments: Record<string, PdfDocumentRecord> | undefined;
		let hadLegacyDocumentsField = false;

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
			this.settingsData = mergedSettings;
			if ("documents" in record) {
				hadLegacyDocumentsField = true;
				if (record.documents && typeof record.documents === "object") {
					legacyDocuments = record.documents;
				}
			}
		}

		await this.loadAllShards();

		if (hadLegacyDocumentsField) {
			await this.migrateLegacyDocuments(legacyDocuments ?? {});
		}
	}

	private async ensureAnnotationsDir(): Promise<void> {
		const dir = this.getAnnotationsDir();
		const adapter = this.host.app.vault.adapter;
		if (!(await adapter.exists(dir))) {
			await adapter.mkdir(dir);
		}
	}

	private async loadAllShards(): Promise<void> {
		this.shards.clear();
		const dir = this.getAnnotationsDir();
		const adapter = this.host.app.vault.adapter;
		if (!(await adapter.exists(dir))) {
			this.rebuildIndices();
			return;
		}

		const listed = await adapter.list(dir);
		const jsonFiles = listed.files.filter((f) => f.toLowerCase().endsWith(".json"));

		await Promise.all(
			jsonFiles.map(async (filePath) => {
				try {
					const content = await adapter.read(filePath);
					const parsed = JSON.parse(content) as Partial<PdfDocumentRecord>;
					if (!parsed || typeof parsed !== "object") return;
					const fileName = filePath.split("/").pop() ?? "";
					const shardKey = fileName.replace(/\.json$/i, "");
					if (!shardKey) return;
					const normalized = this.normalizeDocumentRecord(parsed, parsed.pdfPath ?? "");
					if (!normalized.fingerprint && !shardKey.startsWith("legacy-")) {
						normalized.fingerprint = shardKey;
					}
					this.shards.set(shardKey, normalized);
				} catch (error) {
					console.error(`PDFNexus failed to load shard ${filePath}:`, error);
				}
			}),
		);

		this.rebuildIndices();
	}

	private async migrateLegacyDocuments(
		legacyDocs: Record<string, PdfDocumentRecord>,
	): Promise<void> {
		const entries = Object.entries(legacyDocs);
		let allSucceeded = true;

		if (entries.length > 0) {
			try {
				await this.ensureAnnotationsDir();
			} catch (error) {
				console.error("PDFNexus failed to create annotations directory for migration:", error);
				return;
			}
		}

		for (const [key, rawDoc] of entries) {
			if (!rawDoc || typeof rawDoc !== "object") continue;
			const normalized = this.normalizeDocumentRecord(rawDoc, key);
			const existingKey = this.resolveShardKey(normalized.pdfPath, normalized.fingerprint);
			const targetKey =
				existingKey ??
				(normalized.fingerprint
					? sanitizeShardKey(normalized.fingerprint)
					: legacyShardKey(normalized.pdfPath));

			const existing = this.shards.get(targetKey);
			const merged = existing
				? this.mergeDocumentRecords(existing, normalized)
				: normalized;

			this.shards.set(targetKey, merged);
			try {
				await this.host.app.vault.adapter.write(
					this.getShardPath(targetKey),
					JSON.stringify(merged),
				);
			} catch (error) {
				allSucceeded = false;
				console.error(`PDFNexus failed to migrate shard ${targetKey}:`, error);
			}
		}

		this.rebuildIndices();

		if (allSucceeded) {
			await this.saveSettingsNow();
		}
	}

	private normalizeDocumentRecord(
		value: Partial<PdfDocumentRecord>,
		fallbackPath: string,
	): PdfDocumentRecord {
		const normPath = normalizePath(value.pdfPath || fallbackPath || "");
		const fp =
			typeof value.fingerprint === "string" && value.fingerprint.trim()
				? value.fingerprint.trim()
				: undefined;
		return {
			fingerprint: fp,
			pdfPath: normPath,
			lastOpenedPage: value.lastOpenedPage,
			lastPageOffsetRatio:
				typeof value.lastPageOffsetRatio === "number" &&
				Number.isFinite(value.lastPageOffsetRatio)
					? Math.max(0, Math.min(0.99, value.lastPageOffsetRatio))
					: undefined,
			lastZoom: value.lastZoom,
			lastNotePath: value.lastNotePath ? normalizePath(value.lastNotePath) : undefined,
			annotations: Array.isArray(value.annotations)
				? value.annotations.map((ann) => ({
						...ann,
						pdfPath: normPath,
						imagePath: ann.imagePath ? normalizePath(ann.imagePath) : undefined,
						rects: Array.isArray(ann.rects)
							? ann.rects.map((r) => normalizeRect(r))
							: [],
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

	private mergeDocumentRecords(
		primary: PdfDocumentRecord,
		secondary: PdfDocumentRecord,
	): PdfDocumentRecord {
		const byId = new Map<string, PdfAnnotation>();
		for (const ann of secondary.annotations) {
			byId.set(ann.id, ann);
		}
		for (const ann of primary.annotations) {
			const existing = byId.get(ann.id);
			if (!existing || ann.updatedAt >= existing.updatedAt) {
				byId.set(ann.id, ann);
			}
		}
		const pdfPath = primary.pdfPath || secondary.pdfPath;
		const annotations = Array.from(byId.values()).map((ann) => ({
			...ann,
			pdfPath,
		}));
		return {
			fingerprint: primary.fingerprint ?? secondary.fingerprint,
			pdfPath,
			lastOpenedPage: primary.lastOpenedPage ?? secondary.lastOpenedPage,
			lastPageOffsetRatio:
				primary.lastPageOffsetRatio ?? secondary.lastPageOffsetRatio,
			lastZoom: primary.lastZoom ?? secondary.lastZoom,
			lastNotePath: primary.lastNotePath ?? secondary.lastNotePath,
			annotations,
		};
	}

	private rebuildIndices(): void {
		this.fingerprintIndex.clear();
		this.pathIndex.clear();
		this.annotationIndex.clear();
		this.notePathIndex.clear();

		for (const [shardKey, doc] of this.shards.entries()) {
			if (doc.fingerprint) {
				this.fingerprintIndex.set(doc.fingerprint.toLowerCase(), shardKey);
			}
			if (doc.pdfPath) {
				const existingForPath = this.pathIndex.get(doc.pdfPath);
				// Prefer fingerprinted shards over legacy shards when both claim the same path.
				if (!existingForPath || doc.fingerprint) {
					this.pathIndex.set(doc.pdfPath, shardKey);
				}
			}
			for (const ann of doc.annotations) {
				this.annotationIndex.set(ann.id, shardKey);
				for (const link of ann.noteLinks) {
					this.indexNoteLink(link.notePath, shardKey);
				}
			}
		}
	}

	private indexNoteLink(notePath: string, shardKey: string): void {
		const norm = normalizePath(notePath);
		let set = this.notePathIndex.get(norm);
		if (!set) {
			set = new Set();
			this.notePathIndex.set(norm, set);
		}
		set.add(shardKey);
	}

	get settings(): PDFNexusSettings {
		return this.settingsData;
	}

	async updateSettings(patch: Partial<PDFNexusSettings>): Promise<void> {
		this.settingsData = {
			...this.settingsData,
			...patch,
		};
		await this.saveSettingsNow();
		this.emit();
	}

	private async saveSettingsNow(): Promise<void> {
		await this.host.saveData({
			version: SETTINGS_SCHEMA_VERSION,
			settings: this.settingsData,
		});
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

	private markShardDirty(shardKey: string): void {
		this.deletedShards.delete(shardKey);
		this.dirtyShards.add(shardKey);
		this.scheduleShardFlush();
	}

	private markShardDeleted(shardKey: string): void {
		this.dirtyShards.delete(shardKey);
		this.deletedShards.add(shardKey);
		this.scheduleShardFlush();
	}

	private scheduleShardFlush(): void {
		if (this.shardSaveTimer !== null) {
			window.clearTimeout(this.shardSaveTimer);
		}
		this.shardSaveTimer = window.setTimeout(() => {
			this.shardSaveTimer = null;
			void this.flushDirtyShards();
		}, 250);
	}

	flushDirtyShards(): Promise<void> {
		if (this.shardSaveTimer !== null) {
			window.clearTimeout(this.shardSaveTimer);
			this.shardSaveTimer = null;
		}
		const toWrite = Array.from(this.dirtyShards);
		const toDelete = Array.from(this.deletedShards);
		this.dirtyShards.clear();
		this.deletedShards.clear();

		if (toWrite.length === 0 && toDelete.length === 0) {
			return this.shardFlushChain;
		}

		this.shardFlushChain = this.shardFlushChain.then(async () => {
			const adapter = this.host.app.vault.adapter;
			if (toWrite.length > 0) {
				await this.ensureAnnotationsDir();
				for (const shardKey of toWrite) {
					const record = this.shards.get(shardKey);
					if (!record) continue;
					try {
						await adapter.write(
							this.getShardPath(shardKey),
							JSON.stringify(record),
						);
					} catch (error) {
						console.error(`PDFNexus failed to save shard ${shardKey}:`, error);
					}
				}
			}
			for (const shardKey of toDelete) {
				if (this.shards.has(shardKey)) continue;
				const path = this.getShardPath(shardKey);
				try {
					if (await adapter.exists(path)) {
						await adapter.remove(path);
					}
				} catch (error) {
					console.error(`PDFNexus failed to remove shard ${shardKey}:`, error);
				}
			}
		});

		return this.shardFlushChain;
	}

	resolveShardKey(pdfPath: string, fingerprint?: string): string | undefined {
		if (fingerprint) {
			const byFp = this.fingerprintIndex.get(fingerprint.trim().toLowerCase());
			if (byFp && this.shards.has(byFp)) return byFp;
		}
		if (pdfPath) {
			const byPath = this.pathIndex.get(normalizePath(pdfPath));
			if (byPath && this.shards.has(byPath)) return byPath;
		}
		return undefined;
	}

	getDocument(pdfPath: string, fingerprint?: string): PdfDocumentRecord | undefined {
		const key = this.resolveShardKey(pdfPath, fingerprint);
		return key ? this.shards.get(key) : undefined;
	}

	getDocumentByFingerprint(fingerprint: string): PdfDocumentRecord | undefined {
		const key = this.fingerprintIndex.get(fingerprint.trim().toLowerCase());
		return key ? this.shards.get(key) : undefined;
	}

	findDocumentByAnnotationId(
		annotationId: string,
	): { doc: PdfDocumentRecord; annotation: PdfAnnotation } | undefined {
		const shardKey = this.annotationIndex.get(annotationId);
		if (!shardKey) return undefined;
		const doc = this.shards.get(shardKey);
		if (!doc) return undefined;
		const annotation = doc.annotations.find((a) => a.id === annotationId);
		if (!annotation) return undefined;
		return { doc, annotation };
	}

	getAllDocuments(): PdfDocumentRecord[] {
		return Array.from(this.shards.values());
	}

	getShardEntries(): Array<{ shardKey: string; doc: PdfDocumentRecord }> {
		return Array.from(this.shards.entries()).map(([shardKey, doc]) => ({
			shardKey,
			doc,
		}));
	}

	async deleteShards(shardKeys: string[]): Promise<number> {
		let removed = 0;
		for (const shardKey of shardKeys) {
			if (!this.shards.has(shardKey)) continue;
			this.shards.delete(shardKey);
			this.markShardDeleted(shardKey);
			removed += 1;
		}
		if (removed > 0) {
			this.rebuildIndices();
			await this.flushDirtyShards();
			this.emit();
		}
		return removed;
	}

	/**
	 * Associates an opened PDF's fingerprint with its shard:
	 * - Re-links moved/renamed PDFs automatically via fingerprint.
	 * - Upgrades legacy path-keyed shards to `<fingerprint>.json` and deletes the old shard file.
	 * - Merges cleanly if both a fingerprint shard and a legacy path shard exist.
	 */
	async bindDocumentFingerprint(
		pdfPath: string,
		fingerprint: string,
	): Promise<PdfDocumentRecord | undefined> {
		const normPath = normalizePath(pdfPath);
		const normFp = fingerprint.trim();
		if (!normFp) {
			return this.getDocument(normPath);
		}
		const lowerFp = normFp.toLowerCase();
		const fpKey = this.fingerprintIndex.get(lowerFp);
		const pathKey = this.pathIndex.get(normPath);

		if (!fpKey && !pathKey) {
			return undefined;
		}

		// Case 1: Only fingerprint shard exists (or same shard for both)
		if (fpKey && (!pathKey || pathKey === fpKey)) {
			const record = this.shards.get(fpKey);
			if (!record) return undefined;
			let changed = false;
			if (record.fingerprint !== normFp) {
				record.fingerprint = normFp;
				changed = true;
			}
			if (record.pdfPath !== normPath) {
				record.pdfPath = normPath;
				for (const ann of record.annotations) {
					ann.pdfPath = normPath;
				}
				changed = true;
			}
			if (changed) {
				this.rebuildIndices();
				this.markShardDirty(fpKey);
				await this.flushDirtyShards();
				this.emit();
			}
			return record;
		}

		// Case 2: Only legacy path shard exists -> re-key to `<fingerprint>.json`
		if (!fpKey && pathKey) {
			const record = this.shards.get(pathKey);
			if (!record) return undefined;
			const newKey = sanitizeShardKey(normFp);
			record.fingerprint = normFp;
			record.pdfPath = normPath;
			for (const ann of record.annotations) {
				ann.pdfPath = normPath;
			}
			if (newKey !== pathKey) {
				this.shards.delete(pathKey);
				this.shards.set(newKey, record);
				this.markShardDirty(newKey);
				this.markShardDeleted(pathKey);
			} else {
				this.markShardDirty(newKey);
			}
			this.rebuildIndices();
			await this.flushDirtyShards();
			this.emit();
			return record;
		}

		// Case 3: Both fpKey and pathKey exist and differ -> merge into fpKey and remove pathKey
		if (fpKey && pathKey && fpKey !== pathKey) {
			const fpRecord = this.shards.get(fpKey);
			const pathRecord = this.shards.get(pathKey);
			if (fpRecord && pathRecord) {
				const merged = this.mergeDocumentRecords(
					{ ...fpRecord, pdfPath: normPath, fingerprint: normFp },
					pathRecord,
				);
				this.shards.set(fpKey, merged);
				this.shards.delete(pathKey);
				this.markShardDirty(fpKey);
				this.markShardDeleted(pathKey);
				this.rebuildIndices();
				await this.flushDirtyShards();
				this.emit();
				return merged;
			}
		}

		return this.getDocument(normPath, normFp);
	}

	private ensureDocumentEntry(
		pdfPath: string,
		fingerprint?: string,
	): { shardKey: string; doc: PdfDocumentRecord } {
		const normPath = normalizePath(pdfPath);
		const normFp = fingerprint?.trim() || undefined;
		const existingKey = this.resolveShardKey(normPath, normFp);
		if (existingKey) {
			const existing = this.shards.get(existingKey)!;
			return { shardKey: existingKey, doc: existing };
		}

		const shardKey = normFp ? sanitizeShardKey(normFp) : legacyShardKey(normPath);
		const doc: PdfDocumentRecord = {
			fingerprint: normFp,
			pdfPath: normPath,
			annotations: [],
		};
		this.shards.set(shardKey, doc);
		if (normFp) {
			this.fingerprintIndex.set(normFp.toLowerCase(), shardKey);
		}
		this.pathIndex.set(normPath, shardKey);
		return { shardKey, doc };
	}

	getAnnotations(pdfPath: string, fingerprint?: string): PdfAnnotation[] {
		const doc = this.getDocument(pdfPath, fingerprint);
		if (!doc) return [];
		return [...doc.annotations].sort((a, b) => {
			if (a.page !== b.page) return a.page - b.page;
			const ay = a.rects[0]?.y ?? 0;
			const by = b.rects[0]?.y ?? 0;
			if (Math.abs(ay - by) > 0.005) return ay - by;
			return a.createdAt - b.createdAt;
		});
	}

	getAnnotationsForPage(
		pdfPath: string,
		page: number,
		fingerprint?: string,
	): PdfAnnotation[] {
		const doc = this.getDocument(pdfPath, fingerprint);
		if (!doc) return [];
		return doc.annotations.filter((ann) => ann.page === page);
	}

	getAnnotation(
		pdfPath: string,
		annotationId: string,
		fingerprint?: string,
	): PdfAnnotation | undefined {
		const doc = this.getDocument(pdfPath, fingerprint);
		return doc?.annotations.find((a) => a.id === annotationId);
	}

	getUnsyncedAnnotations(
		pdfPath: string,
		notePath?: string,
		fingerprint?: string,
	): PdfAnnotation[] {
		const anns = this.getAnnotations(pdfPath, fingerprint);
		if (!notePath) {
			return anns.filter((a) => a.noteLinks.length === 0);
		}
		const normNote = normalizePath(notePath);
		return anns.filter((a) => !a.noteLinks.some((link) => link.notePath === normNote));
	}

	addAnnotation(params: {
		pdfPath: string;
		fingerprint?: string;
		page: number;
		kind: AnnotationKind;
		color: HighlightColorKey;
		text: string;
		comment?: string;
		imagePath?: string;
		rects: NormalizedRect[];
	}): PdfAnnotation {
		const { shardKey, doc } = this.ensureDocumentEntry(params.pdfPath, params.fingerprint);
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
			rects: params.rects.map((r) => normalizeRect(r)),
			createdAt: now,
			updatedAt: now,
			noteLinks: [],
		};
		doc.annotations.push(annotation);
		this.annotationIndex.set(annotation.id, shardKey);
		this.markShardDirty(shardKey);
		this.emit();
		return annotation;
	}

	/**
	 * Hydrates an embedded PDFNexus annotation discovered inside a PDF file
	 * using its original ID if it is not already present in the shard.
	 */
	importEmbeddedAnnotation(params: {
		id: string;
		pdfPath: string;
		fingerprint?: string;
		page: number;
		kind: AnnotationKind;
		color: HighlightColorKey;
		text: string;
		comment?: string;
		rects: NormalizedRect[];
		createdAt?: number;
		updatedAt?: number;
	}): PdfAnnotation | undefined {
		const { shardKey, doc } = this.ensureDocumentEntry(params.pdfPath, params.fingerprint);
		if (doc.annotations.some((a) => a.id === params.id)) {
			return undefined;
		}
		const now = Date.now();
		const createdAt = params.createdAt ?? now;
		const updatedAt = params.updatedAt ?? createdAt;
		const annotation: PdfAnnotation = {
			id: params.id,
			pdfPath: doc.pdfPath,
			page: params.page,
			kind: params.kind,
			color: params.color,
			text: params.text.trim(),
			comment: (params.comment ?? "").trim(),
			rects: params.rects.map((r) => normalizeRect(r)),
			createdAt,
			updatedAt,
			noteLinks: [],
		};
		doc.annotations.push(annotation);
		this.annotationIndex.set(annotation.id, shardKey);
		this.markShardDirty(shardKey);
		this.emit();
		return annotation;
	}

	setAnnotationImagePath(
		pdfPath: string,
		annotationId: string,
		imagePath: string,
		fingerprint?: string,
	): PdfAnnotation | undefined {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey) return undefined;
		const doc = this.shards.get(shardKey);
		const ann = doc?.annotations.find((a) => a.id === annotationId);
		if (!ann) return undefined;
		ann.imagePath = normalizePath(imagePath);
		ann.updatedAt = Date.now();
		this.markShardDirty(shardKey);
		this.emit();
		return ann;
	}

	updateAnnotation(
		pdfPath: string,
		annotationId: string,
		patch: Partial<Pick<PdfAnnotation, "comment" | "color" | "text" | "kind">>,
		fingerprint?: string,
	): PdfAnnotation | undefined {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey) return undefined;
		const doc = this.shards.get(shardKey);
		const ann = doc?.annotations.find((a) => a.id === annotationId);
		if (!ann) return undefined;
		if (patch.comment !== undefined) ann.comment = patch.comment.trim();
		if (patch.color !== undefined) ann.color = patch.color;
		if (patch.text !== undefined) ann.text = patch.text.trim();
		if (patch.kind !== undefined) ann.kind = patch.kind;
		ann.updatedAt = Date.now();
		this.markShardDirty(shardKey);
		this.emit();
		return ann;
	}

	recordNoteLink(
		pdfPath: string,
		annotationId: string,
		notePath: string,
		blockId: string,
		fingerprint?: string,
	): AnnotationNoteLink | undefined {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey) return undefined;
		const doc = this.shards.get(shardKey);
		const ann = doc?.annotations.find((a) => a.id === annotationId);
		if (!ann) return undefined;
		const normNote = normalizePath(notePath);
		const existing = ann.noteLinks.find((l) => l.notePath === normNote);
		if (existing) {
			existing.blockId = blockId;
			existing.syncedAt = Date.now();
			this.markShardDirty(shardKey);
			this.emit();
			return existing;
		}
		const link: AnnotationNoteLink = {
			notePath: normNote,
			blockId,
			syncedAt: Date.now(),
		};
		ann.noteLinks.push(link);
		this.indexNoteLink(normNote, shardKey);
		this.markShardDirty(shardKey);
		this.emit();
		return link;
	}

	hasNoteLinksForNote(notePath: string): boolean {
		const set = this.notePathIndex.get(normalizePath(notePath));
		return Boolean(set && set.size > 0);
	}

	pruneMissingBlocksForNote(
		notePath: string,
		isBlockPresent: (blockId: string) => boolean,
		graceMs = 500,
	): number {
		const normNote = normalizePath(notePath);
		const shardKeys = this.notePathIndex.get(normNote);
		if (!shardKeys || shardKeys.size === 0) return 0;

		const now = Date.now();
		let prunedCount = 0;

		for (const shardKey of Array.from(shardKeys)) {
			const doc = this.shards.get(shardKey);
			if (!doc) {
				shardKeys.delete(shardKey);
				continue;
			}

			let shardChanged = false;
			let stillReferencesNote = false;

			for (const ann of doc.annotations) {
				if (ann.noteLinks.length === 0) continue;
				const nextLinks = ann.noteLinks.filter((link) => {
					if (link.notePath !== normNote) return true;
					if (graceMs > 0 && now - link.syncedAt < graceMs) {
						stillReferencesNote = true;
						return true;
					}
					if (isBlockPresent(link.blockId)) {
						stillReferencesNote = true;
						return true;
					}
					prunedCount += 1;
					return false;
				});
				if (nextLinks.length !== ann.noteLinks.length) {
					ann.noteLinks = nextLinks;
					shardChanged = true;
				}
			}

			if (!stillReferencesNote) {
				shardKeys.delete(shardKey);
			}
			if (shardChanged) {
				this.markShardDirty(shardKey);
			}
		}

		if (shardKeys.size === 0) {
			this.notePathIndex.delete(normNote);
		}

		if (prunedCount > 0) {
			this.emit();
		}
		return prunedCount;
	}

	deleteAnnotation(
		pdfPath: string,
		annotationId: string,
		fingerprint?: string,
	): PdfAnnotation | undefined {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey) return undefined;
		const doc = this.shards.get(shardKey);
		if (!doc) return undefined;
		const index = doc.annotations.findIndex((a) => a.id === annotationId);
		if (index === -1) return undefined;
		const [removed] = doc.annotations.splice(index, 1);
		this.annotationIndex.delete(annotationId);
		this.markShardDirty(shardKey);
		this.emit();
		return removed;
	}

	batchUpdateColor(
		pdfPath: string,
		ids: string[],
		color: HighlightColorKey,
		fingerprint?: string,
	): number {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey || ids.length === 0) return 0;
		const doc = this.shards.get(shardKey);
		if (!doc) return 0;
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
			this.markShardDirty(shardKey);
			this.emit();
		}
		return count;
	}

	batchDeleteAnnotations(
		pdfPath: string,
		ids: string[],
		fingerprint?: string,
	): number {
		const shardKey = this.resolveShardKey(pdfPath, fingerprint);
		if (!shardKey || ids.length === 0) return 0;
		const doc = this.shards.get(shardKey);
		if (!doc) return 0;
		const idSet = new Set(ids);
		const before = doc.annotations.length;
		doc.annotations = doc.annotations.filter((ann) => !idSet.has(ann.id));
		const removed = before - doc.annotations.length;
		if (removed > 0) {
			for (const id of ids) {
				this.annotationIndex.delete(id);
			}
			this.markShardDirty(shardKey);
			this.emit();
		}
		return removed;
	}

	setDocumentState(
		pdfPath: string,
		patch: Partial<
			Pick<
				PdfDocumentRecord,
				"lastOpenedPage" | "lastPageOffsetRatio" | "lastZoom" | "lastNotePath"
			>
		>,
		fingerprint?: string,
	): void {
		const { shardKey, doc } = this.ensureDocumentEntry(pdfPath, fingerprint);
		let changed = false;
		if (patch.lastOpenedPage !== undefined && doc.lastOpenedPage !== patch.lastOpenedPage) {
			doc.lastOpenedPage = patch.lastOpenedPage;
			changed = true;
		}
		if (patch.lastPageOffsetRatio !== undefined) {
			const clamped = Math.round(Math.max(0, Math.min(0.99, patch.lastPageOffsetRatio)) * 10000) / 10000;
			if (doc.lastPageOffsetRatio !== clamped) {
				doc.lastPageOffsetRatio = clamped;
				changed = true;
			}
		}
		if (patch.lastZoom !== undefined && doc.lastZoom !== patch.lastZoom) {
			doc.lastZoom = patch.lastZoom;
			changed = true;
		}
		if (patch.lastNotePath !== undefined) {
			const nextNote = patch.lastNotePath ? normalizePath(patch.lastNotePath) : undefined;
			if (doc.lastNotePath !== nextNote) {
				doc.lastNotePath = nextNote;
				changed = true;
			}
		}
		if (changed) {
			this.markShardDirty(shardKey);
		}
	}

	handleRename(oldPath: string, newPath: string): boolean {
		const oldNorm = normalizePath(oldPath);
		const newNorm = normalizePath(newPath);
		let changed = false;

		for (const [shardKey, doc] of this.shards.entries()) {
			let shardChanged = false;

			if (doc.pdfPath === oldNorm) {
				doc.pdfPath = newNorm;
				for (const ann of doc.annotations) {
					ann.pdfPath = newNorm;
				}
				shardChanged = true;
			}

			if (doc.lastNotePath === oldNorm) {
				doc.lastNotePath = newNorm;
				shardChanged = true;
			}

			for (const ann of doc.annotations) {
				if (ann.imagePath === oldNorm) {
					ann.imagePath = newNorm;
					shardChanged = true;
				}
				for (const link of ann.noteLinks) {
					if (link.notePath === oldNorm) {
						link.notePath = newNorm;
						shardChanged = true;
					}
				}
			}

			if (shardChanged) {
				this.markShardDirty(shardKey);
				changed = true;
			}
		}

		if (changed) {
			this.rebuildIndices();
			this.emit();
		}
		return changed;
	}

	handleDelete(deletedPath: string): boolean {
		const norm = normalizePath(deletedPath);
		let changed = false;

		for (const [shardKey, doc] of Array.from(this.shards.entries())) {
			if (doc.pdfPath === norm) {
				// Preserve fingerprinted shards that have annotations by default so external
				// move/rename (which Obsidian sees as delete + create) recovers all annotations
				// when reopened, unless the user enables automatic deletion on PDF delete.
				if (
					!this.settingsData.deleteAnnotationsOnPdfDelete &&
					doc.fingerprint &&
					doc.annotations.length > 0
				) {
					if (this.pathIndex.get(norm) === shardKey) {
						this.pathIndex.delete(norm);
					}
				} else {
					this.shards.delete(shardKey);
					this.markShardDeleted(shardKey);
					changed = true;
				}
				continue;
			}

			let shardChanged = false;
			if (doc.lastNotePath === norm) {
				doc.lastNotePath = undefined;
				shardChanged = true;
			}
			for (const ann of doc.annotations) {
				const before = ann.noteLinks.length;
				ann.noteLinks = ann.noteLinks.filter((link) => link.notePath !== norm);
				if (ann.noteLinks.length !== before) {
					shardChanged = true;
				}
			}
			if (shardChanged) {
				this.markShardDirty(shardKey);
				changed = true;
			}
		}

		if (changed) {
			this.rebuildIndices();
			this.emit();
		}
		return changed;
	}

	dispose(): void {
		void this.flushDirtyShards();
		this.listeners.clear();
	}
}
