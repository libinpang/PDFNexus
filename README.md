# PDFNexus

An Obsidian plugin for reading, highlighting, annotating, and capturing PDF excerpts with **bidirectional links** to your Markdown notes and native frontmatter properties.

## Features

- **Integrated PDF reader** powered by Obsidian's built-in `loadPdfJs()` engine:
  - Continuous lazy-rendered scrolling, page navigation, zoom / fit-to-width, and high-DPI offscreen double-buffered rendering.
  - Isolated canvas glyph rendering (`disableFontFace: true`) to prevent cross-PDF font collisions (garbled glyphs) and missing text in popped-out windows.
  - Sub-pixel text selection layer supporting PDF.js v4 `TextLayer`, v3 `renderTextLayer`, and canvas-measured `scaleX` + ascent fallback.
- **Popout window support**: floating popovers, selection toolbars, search highlights, text selection, and area capture work inside popped-out Obsidian windows as well as the main window, and automatically rebind when tabs move between windows.
- **Highlights, underlines, comments, and image excerpts**:
  - 5 flat highlight colors with seam-free single-opacity multi-line rendering (works on both light and dark PDFs).
  - Floating selection toolbar positioned outside the selected text.
  - **Area capture (Crop tool)**: drag over any figure, table, or equation to save a high-resolution PNG into your vault's assets folder and embed it directly in your linked note.
  - Clicking any annotation opens an action popover right beside the mark (edit comment, change color, sync/update note, jump to note, copy link, delete).
- **Compact floating PDF search (`Cmd/Ctrl+F`)**:
  - Non-intrusive top-right floating search card with highlighted keyword snippets.
  - Highlights every match directly on the PDF page (active match in orange, others in yellow) and smoothly scrolls the active match into the center of the viewport.
- **Linked notes via frontmatter properties**:
  - Creates clean blank notes containing only the configurable frontmatter property (default: `related pdf`) pointing to the PDF with a standard Obsidian wikilink (`"[[path/to/file.pdf]]"`).
  - Supports multiple notes linked to the same PDF, visible in Obsidian's Properties panel, Backlinks, and Graph view.
  - Native Obsidian folder autocomplete (`AbstractInputSuggest`) in settings and the Create Linked Note modal.
- **Bidirectional jump links**:
  - **Note → PDF**: Every synced callout includes both a native Obsidian link (`[[file.pdf#page=N|p.N]]`) and a deep link (`[↗ PDFNexus](obsidian://pdf-nexus?...)`) that opens the PDF in PDFNexus, jumps to the exact page, and highlights the exact annotation.
  - **PDF → Note**: Every synced annotation stores its target note and block ID (`^pnx-xxxxxxxx`). Clicking **Jump to note** opens the note directly at that exact block.
- **Auto-sync, manual sync & multi-select batch actions**:
  - Toggle **Auto-sync / Manual sync** directly from the toolbar.
  - Unsynced annotations can be synced individually to the active linked note or to **any** note in your vault (automatically adding the `related pdf` property if missing).
  - Click the **multi-select toggle button** in the sidebar (or `Cmd/Ctrl` / `Shift` + click) to show checkboxes and perform batch **sync**, **send to chosen note**, **recolor**, **copy jump links**, or **delete** (with confirmation).
- **Rename & move safe**: tracks vault `rename` events to keep annotation paths and note links intact.
- **Cross-platform (`isDesktopOnly: false`)**: uses only Web and Obsidian public APIs.

## Opening PDFs

- Click the **PDFNexus** ribbon icon to pick any PDF in your vault.
- Right-click any `.pdf` file in the File Explorer → **Open in PDFNexus**.
- Right-click any linked `.md` note → **Open source PDF in PDFNexus**.
- Use the Command Palette: **Open PDF in PDFNexus**, **Open current PDF in PDFNexus**, **Create linked note for current PDF**, or **Link existing note to current PDF**.
- Optional setting: **Open PDF files in PDFNexus automatically** (disabled by default).

## Data & Deletion Behavior

- Annotation data is stored in the plugin's `data.json`.
- **Renaming or moving** a PDF or linked note preserves all annotations and updates references automatically.
- **Deleting a PDF** removes its internal annotation record from `data.json`, while **already-synced Markdown callouts, frontmatter properties, and saved PNG screenshots are kept intact** so your notes are never damaged.
- **Deleting a linked note** removes only that note's link entry from `noteLinks`; PDF annotations remain intact.

## Installation

### Manual

1. Copy `main.js`, `manifest.json`, and `styles.css` into `<your-vault>/.obsidian/plugins/pdf-nexus/`.
2. Reload Obsidian and enable **PDFNexus** under **Settings → Community plugins**.

> **Note for Community Plugin submission:** Obsidian requires the plugin folder name to match the lowercase `id` in `manifest.json` (`pdf-nexus`).

## Development

```bash
npm install
npm run build
npm run lint
```
