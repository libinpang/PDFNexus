# PDFNexus

An Obsidian plugin for reading, highlighting, annotating, and capturing PDF excerpts with **bidirectional links** to your Markdown notes and native frontmatter properties.

## Features

- **Integrated PDF reader** powered by Obsidian's built-in `loadPdfJs()` engine (no external PDF binary or bloated bundle).
- **Text selection, highlights, underlines, and comments** across 5 colors with normalized page coordinates that stay aligned at any zoom level.
- **Area image capture (Crop tool)**: drag over any figure, table, or equation to save a high-resolution PNG into your vault's assets folder and embed it directly in your linked note.
- **Linked notes via frontmatter properties**: creates or updates a configurable property (default: `related pdf`) whose value is a standard Obsidian wikilink (`"[[path/to/file.pdf]]"`), making relationships visible in Obsidian's Properties panel, Backlinks, and Graph view.
- **Bidirectional jump links**:
  - **Note → PDF**: Every synced callout includes both a native Obsidian link (`[[file.pdf#page=N|p.N]]`) and a deep link (`[↗ PDFNexus](obsidian://pdf-nexus?...)`) that opens the PDF inside PDFNexus, scrolls to the exact page, and pulses the exact highlight or figure box.
  - **PDF → Note**: Every synced annotation stores its target note and block ID (`^pnx-xxxxxxxx`). Clicking **Jump to note** opens the note directly at that exact block.
- **Incremental annotation syncing**:
  - Toggle **Auto-sync** on/off right from the toolbar.
  - Unsynced annotations are badged in the sidebar and can be added individually or in bulk with one click (**Add N to note**).
  - Edit comments or colors anytime and push updates straight back into the exact existing block in the note.
- **Rename & move safe**: tracks vault `rename` and `delete` events to keep annotation links intact.
- **Cross-platform (`isDesktopOnly: false`)**: uses only Web and Obsidian public APIs.

## Opening PDFs

- Click the **PDFNexus** ribbon icon to pick any PDF in your vault.
- Right-click any `.pdf` file in the File Explorer → **Open in PDFNexus**.
- Right-click any linked `.md` note → **Open source PDF in PDFNexus**.
- Use the Command Palette: **Open PDF in PDFNexus** or **Open current PDF in PDFNexus**.
- Optional setting: **Open PDF files in PDFNexus automatically** (disabled by default).

## Development

```bash
npm install
npm run build
npm run lint
```

> **Note for Community Plugin submission:** Obsidian requires the plugin folder name to match the lowercase `id` in `manifest.json` (`pdf-nexus`).
