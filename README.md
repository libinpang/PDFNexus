<p align="center">
  <img src="docs/hero-banner.svg" alt="PDFNexus Banner" width="100%" />
</p>

<p align="center">
  <strong>Read, annotate, crop, and export PDFs in Obsidian with true bidirectional note links.</strong>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#interface-overview">Interface</a> ·
  <a href="#features--usage">Features</a> ·
  <a href="#settings">Settings</a> ·
  <a href="#installation">Installation</a>
</p>

<p align="center">
  <img alt="Obsidian" src="https://img.shields.io/badge/Obsidian-1.5.0%2B-7c3aed?style=flat-square&logo=obsidian&logoColor=white" />
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Desktop%20%26%20Mobile-2ea043?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" />
</p>

---

## Highlights

- **All-in-One Reading & Annotation**: Read PDFs, highlight or underline text in 5 colors, add comments, search across pages, and capture high-resolution image excerpts — right inside Obsidian on Desktop, Mobile, and Popout Windows.
- **True Bidirectional Note Linking**: Connects PDFs and Markdown notes using standard frontmatter properties (`related pdf`), native page links, and block IDs — fully compatible with Obsidian's **Properties**, **Backlinks**, **Graph View**, and **Dataview / Bases**.
- **Flexible Sync & Batch Operations**: Switch between automatic and manual sync anytime, link one PDF to multiple notes, sync annotations to any note in your vault, and manage marks in bulk with multi-select.
- **Live Sync Status Tracking**: Delete a synced callout in your Markdown note and PDFNexus automatically marks that annotation as **Unsynced** again — no stale status.
- **Rename-Resilient Storage**: Annotations are stored cleanly per PDF and matched by document fingerprint, so moving or renaming PDFs — even outside Obsidian — keeps your annotations and jump links working.
- **Export Back to Standard PDF**: Write your highlights, underlines, area boxes, and comments into standard PDF annotations (as a new copy or directly into the PDF) so you can view or share them in Apple Preview, Adobe Acrobat, Zotero, and other PDF readers.
- **Flexible Screenshot Locations**: Save cropped figure PNGs under the current PDF's folder (default: `assets/`), alongside the linked note, in a central vault folder, or following Obsidian's attachment settings.

---

## Workflow

<p align="center">
  <img src="docs/workflow-overview.svg" alt="PDFNexus Workflow" width="100%" />
</p>

---

## Interface Overview

<p align="center">
  <img src="docs/ui-guide.svg" alt="PDFNexus Interface Overview" width="100%" />
</p>

| # | Area | Description |
| :---: | :--- | :--- |
| **1** | **Highlights & Marks** | Highlight or underline text in 5 colors; click any mark to inspect or jump to its linked note. |
| **2** | **Quick Action Popover** | Appears beside the clicked mark to recolor, edit comments, jump to the note, sync/update, copy a deep link, or delete. |
| **3** | **In-PDF Search** | Press `Cmd/Ctrl+F` to search across all pages with inline highlights and clickable result snippets. |
| **4** | **Area Screenshot Capture** | Drag over figures, tables, or equations to save crisp PNG excerpts and embed them in your notes. |
| **5** | **Export to PDF** | Write your annotations back into standard PDF annotations for viewing or sharing outside Obsidian. |

---

## Features & Usage

### 1. Open & Read PDFs

Open any PDF in your vault via:
- **Left Ribbon**: Click the PDFNexus icon to pick any PDF.
- **File Explorer**: Right-click a `.pdf` → **Open in PDFNexus**, or right-click a linked `.md` note → **Open source PDF in PDFNexus**.
- **Command Palette** (`Cmd/Ctrl+P`): `Open PDF in PDFNexus`, `Open current PDF in PDFNexus`, `Create linked note for current PDF`, `Link existing note to current PDF`, `Export annotations to PDF`.
- **Auto-open (optional)**: Enable **Open PDF files in PDFNexus automatically** in Settings. You can always open the current page in Obsidian's built-in viewer from the toolbar (`↗`).

Supports continuous scrolling, zoom controls (click the percentage to fit width), full-document search (`Cmd/Ctrl+F`), and Obsidian Popout Windows.

### 2. Highlight, Comment & Capture Figures

- **Select tool** (default): Select text to bring up a quick toolbar for highlighting, underlining, commenting, or copying.
- **Highlight / Underline tools**: Highlight or underline immediately on drag using the active toolbar color.
- **Area Capture tool**: Drag a rectangle over any figure, table, or equation to save a high-resolution PNG and embed it as `![[...png]]` in your linked note.

### 3. Link Notes & Bidirectional Sync

In the **Linked notes** panel on the right:
- **Create a linked note** (`file-plus`): Creates a clean note with only the frontmatter link property:

  ```yaml
  ---
  related pdf: "[[References/paper.pdf]]"
  ---
  ```

- **Link an existing note** (`link-2`): Connects any Markdown note in your vault. One PDF can link to multiple notes — select which note is active for syncing, or open it in a split pane.

Synced annotations are inserted as clean Obsidian callouts:

```markdown
> [!quote]+ Highlight · Yellow · p.3
> Selected passage from the PDF...
>
> **Note:** Optional personal comment
>
> [[References/paper.pdf#page=3|p.3]] · [↗ PDFNexus](obsidian://pdf-nexus?...) ^pnx-a1b2c3d4
```

```markdown
> [!example]+ Image excerpt · p.5
> ![[assets/paper-p5-e5f6g7h8.png]]
>
> [[References/paper.pdf#page=5|p.5]] · [↗ PDFNexus](obsidian://pdf-nexus?...) ^pnx-e5f6g7h8
```

- **Note → PDF**: Click `↗ PDFNexus` to jump straight to the exact page and mark (works even after renaming or moving the PDF). Native `[[...#page=N|p.N]]` links also work without the plugin.
- **PDF → Note**: Click `↗` on any synced card or **Jump to note** in the popover to open the exact callout block in the linked note.
- **Auto-sync & Manual Sync**: Toggle **Auto-sync / Manual sync** in the toolbar. Unsynced items can be synced individually, sent to any note in your vault, or updated in place after editing comments/colors.
- **Live Sync Status**: If you remove a synced callout from your note, PDFNexus automatically updates that annotation back to **Unsynced**.

### 4. Multi-Select & Batch Actions

Click the multi-select toggle beside the filter tabs (`All / Text / Images / Unsynced`) — or use `Cmd/Ctrl + Click` / `Shift + Click` — to batch **Sync**, **Send to another note**, **Recolor**, **Copy jump links**, or **Delete** selected annotations.

### 5. Export Annotations to PDF

Click the **Download** button in the toolbar, run `Export annotations to PDF` from the Command Palette, or right-click an annotated PDF in the File Explorer:
- **Save as annotated copy** *(recommended)*: Creates `<filename> (annotated).pdf` beside the original file without altering the source PDF.
- **Overwrite original PDF**: Updates PDFNexus annotations directly in the PDF without creating duplicates, while keeping annotations created in other PDF apps intact.
- Supports highlights, underlines, area boxes, and Unicode/CJK comments across rotated and cropped pages, viewable in Apple Preview, Adobe Acrobat, Zotero, Chrome, and Obsidian's built-in PDF viewer.

---

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| Frontmatter property name | `related pdf` | Frontmatter property linking notes to PDFs. |
| Default note folder | *(PDF folder)* | Default folder for newly created linked notes. |
| Annotations section heading | *(blank)* | Optional heading under which synced callouts are inserted. |
| Image excerpts location | `Subfolder under current PDF's folder` | Choose where captured PNGs are saved (PDF folder, PDF subfolder, linked note folder, linked note subfolder, specified folder, or Obsidian's attachment setting). |
| Attachment subfolder name | `assets` | Subfolder name used by subfolder modes (supports nested paths like `assets/images`). |
| Image excerpts folder | `PDFNexus Assets` | Folder path used when **Specified folder** mode is selected. |
| Include native PDF page link | `ON` | Include `[[file.pdf#page=N|p.N]]` alongside the PDFNexus jump link. |
| Auto-sync new annotations | `ON` | Automatically sync new annotations to the active linked note. |
| Open linked notes in split pane | `ON` | Open linked notes beside the PDF instead of replacing the tab. |
| Open PDF files in PDFNexus automatically | `OFF` | Open PDFs in PDFNexus by default instead of Obsidian's built-in viewer. |
| Default highlight color | `Yellow` | Initial highlight/underline color. |
| Default zoom | `1.25` | Initial zoom level for newly opened PDFs. |
| Show sidebar by default | `ON` | Show the Linked Notes & Annotations sidebar on open. |
| Delete annotations when PDF is deleted | `OFF` | Automatically remove a PDF's stored annotation file when the PDF is deleted. Disabled by default so externally moved or restored PDFs can recover annotations by fingerprint. |
| Clean up orphaned annotation files | *(action)* | Scan for annotation files whose source PDF no longer exists in the vault (automatically re-linking moved PDFs by fingerprint) and delete orphaned files. Also available via Command Palette (`Clean up orphaned annotation files`). |

---

## Data & Safety

- **Non-destructive by default**: PDFNexus never modifies your original PDF files unless you explicitly choose **Overwrite original PDF** when exporting.
- **Lightweight per-PDF storage**: Global settings live in `data.json`, while each PDF's annotations are stored in its own small file under `<plugin-folder>/annotations/` — fast to write and friendly to cloud sync.
- **Safe across renames & deletions**: Moving or renaming PDFs preserves annotations via document fingerprints. Deleting a PDF or removing an annotation in PDFNexus never deletes your synced Markdown callouts or saved PNG screenshots.

---

## Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/libinpang/PDFNexus/releases).
2. Place them in `<your-vault>/.obsidian/plugins/pdf-nexus/`.
3. Reload Obsidian and enable **PDFNexus** in **Settings → Community plugins**.

## Development

```bash
npm install
npm run check
npm run build
```

## License

MIT
