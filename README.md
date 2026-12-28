<p align="center">
  <img src="docs/hero-banner.svg" alt="PDFNexus Banner" width="100%" />
</p>

<p align="center">
  <strong>Read, highlight, crop, and annotate PDFs in Obsidian with true bidirectional note links.</strong>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="#workflow">Workflow</a> ·
  <a href="#interface-overview">Interface</a> ·
  <a href="#detailed-usage">Usage Guide</a> ·
  <a href="#settings">Settings</a> ·
  <a href="#installation">Installation</a>
</p>

<p align="center">
  <img alt="Obsidian" src="https://img.shields.io/badge/Obsidian-1.5.0%2B-7c3aed?style=flat-square&logo=obsidian&logoColor=white" />
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Desktop%20%26%20Mobile-2ea043?style=flat-square" />
  <img alt="Engine" src="https://img.shields.io/badge/Engine-Built--in%20PDF.js-3b7a9e?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" />
</p>

---

## Why PDFNexus?

Most PDF workflows split your reading and thinking across separate apps. **PDFNexus** brings reading, highlighting, figure cropping, and note linking directly into Obsidian using only built-in `loadPdfJs()` and public Obsidian APIs — no external PDF binaries, no bloated bundle, and full compatibility with Obsidian's **Properties**, **Backlinks**, **Graph View**, and **Popout Windows**.

---

## Workflow

<p align="center">
  <img src="docs/workflow-overview.svg" alt="PDFNexus Workflow" width="100%" />
</p>

```mermaid
flowchart LR
    A["Vault PDF"] --> B["PDFNexus Reader"]
    B --> C["Highlight / Underline / Comment / Crop PNG"]
    C --> D{"Auto-sync?"}
    D -- "ON" --> E["Linked Markdown Note"]
    D -- "OFF" --> F["Saved locally (Unsynced)"]
    F -->|"Single Sync / Multi-select Batch"| E
    E -->|"related pdf: [[file.pdf]]"| A
    E -->|"[[file.pdf#page=N]] / obsidian://pdf-nexus?..."| B
    B -->|"Jump to note (^pnx-xxxxxxxx)"| E
```

---

## Interface Overview

<p align="center">
  <img src="docs/ui-guide.svg" alt="PDFNexus Interface Overview" width="100%" />
</p>

| Callout | Element | What it does |
| :---: | :--- | :--- |
| **1** | **Seam-free highlight** | Multi-line highlights render inside a single opacity group so adjacent line edges never show dark overlap stripes (works on both light and dark PDFs). |
| **2** | **Annotation popover** | Opens right beside the clicked mark (also in popped-out windows). Change color, edit comment, jump to note, update/sync block, copy deep link, or delete. |
| **3** | **Compact floating search** | `Cmd/Ctrl+F` opens a 340px card at the top-right of the PDF stage. Highlights every match on the page (active match in orange) and scrolls it to center. |
| **4** | **Area crop box** | Drag with the Crop tool to capture a 2.5× PNG excerpt saved to your assets folder and embedded as `![[...png]]` in your linked note. |

---

## Detailed Usage

### 1. Open a PDF

You can open any PDF in PDFNexus from multiple entry points:

- **Ribbon icon**: Click the PDFNexus icon on the left ribbon to open a searchable PDF picker.
- **File Explorer**: Right-click any `.pdf` file → **Open in PDFNexus**.
- **Linked note context menu**: Right-click any `.md` note whose `related pdf` property points to a PDF → **Open source PDF in PDFNexus**.
- **Command Palette** (`Cmd/Ctrl+P`):
  - `Open PDF in PDFNexus`
  - `Open current PDF in PDFNexus`
  - `Create linked note for current PDF`
  - `Link existing note to current PDF`
- **Auto-open (optional)**: Enable **Open PDF files in PDFNexus automatically** in Settings (off by default). You can still switch back to Obsidian's built-in viewer anytime using the `↗` toolbar button.

### 2. Read & Search

- **Continuous scrolling** with lazy `IntersectionObserver` page rendering.
- **Offscreen double-buffered rendering** with dynamic DPR capping prevents flashing white pages during fast zoom/scroll.
- **Isolated canvas glyph rendering (`disableFontFace: true`)** avoids cross-PDF font-name collisions (garbled glyphs) and missing text in popped-out windows.
- **Zoom controls**: `-` / `+` buttons, or click the percentage button (e.g. `125%`) to **fit to width**.
- **Search (`Cmd/Ctrl+F`)**: Type a keyword, press `Enter` / `Shift+Enter` (or click `⌃` / `⌄`) to cycle matches, or click any snippet row. Press `Esc` or `×` to close and clear highlights.

### 3. Highlight, Underline, Comment & Crop

- **Select tool** (default): Select text normally. A floating toolbar appears **centered outside your selection** with 5 flat highlight colors, Underline, Highlight with comment, and Copy.
- **Highlight / Underline tool**: Immediately creates a mark on mouse release using the active toolbar color.
- **Area Capture / Crop tool** (`crop` icon): Drag a rectangle over any figure, table, or equation. A crisp 2.5× PNG is saved in your configured assets folder (default: `PDFNexus Assets/`).
- **Popout windows**: Popping a PDFNexus tab out into a new Obsidian window automatically rebinds PDF rendering, selection, drag cropping, search highlights, and popovers to that window.

### 4. Link Notes & Frontmatter Properties

In the right sidebar under **Linked notes**:

- **Create new linked note** (`file-plus` icon): Choose title and folder (with native Obsidian folder autocomplete). The newly created note is completely **blank in the body** and contains only the frontmatter property:

  ```yaml
  ---
  related pdf: "[[References/paper.pdf]]"
  ---
  ```

- **Link existing note** (`link-2` icon): Pick any Markdown note in your vault to add/append the `related pdf` wikilink property.
- **Multiple notes per PDF**: One PDF can link to multiple notes. Click a note row (centered radio dot) to choose the active sync target, or click `↗` to open it in a split pane.

### 5. Sync Annotations & Bidirectional Jumps

When synced, each annotation is appended as a clean Obsidian callout with a unique block ID:

```markdown
> [!quote]+ Highlight · Yellow · p.3
> Selected passage from the PDF...
>
> **Note:** Optional personal comment
>
> [[References/paper.pdf#page=3|p.3]] · [↗ PDFNexus](obsidian://pdf-nexus?vault=MyVault&file=References%2Fpaper.pdf&page=3&ann=a1b2c3d4) ^pnx-a1b2c3d4
```

Image excerpts embed the saved screenshot cleanly:

```markdown
> [!example]+ Image excerpt · p.5
> ![[PDFNexus Assets/paper-p5-e5f6g7h8.png]]
>
> [[References/paper.pdf#page=5|p.5]] · [↗ PDFNexus](obsidian://pdf-nexus?vault=MyVault&file=References%2Fpaper.pdf&page=5&ann=e5f6g7h8) ^pnx-e5f6g7h8
```

- **Note → PDF**:
  - Click `↗ PDFNexus` to open the PDF in PDFNexus (reusing an existing tab if open), jump to the exact page, and pulse the exact mark.
  - Click `[[...#page=N|p.N]]` for a native Obsidian link that works in Graph View, Backlinks, and even without the plugin.
- **PDF → Note**:
  - Click `↗` on any synced annotation card or **Jump to note** in its popover to jump straight to `^pnx-xxxxxxxx` in the linked note.
- **Auto-sync vs. Manual sync**:
  - Toggle **Auto-sync / Manual sync** directly from the toolbar.
  - Unsynced items display an `Unsynced` badge and a crisp **`Sync`** pill button on the card.
  - Use the card's `…` menu → **Sync to chosen note…** (or the popover's **Choose note…**) to sync any annotation to **any** note in your vault (automatically adding `related pdf` if missing).
  - After editing a comment or color, click **`Update`** (`refresh-cw`) to update the exact callout block in place without touching surrounding note content.

### 6. Multi-Select & Batch Actions

- Click the **multi-select toggle button** (`list-checks` icon) beside the segmented filter bar (`All / Text / Images / Unsynced`) to enter multi-select mode and reveal checkboxes.
- Click cards/checkboxes to toggle selection, or use **`Shift + Click`** for range selection. (Power users can also `Cmd/Ctrl + Click` any card or PDF mark directly.)
- From the batch action bar, you can:
  - **Select all / Clear / Done** (or press `Esc` to exit)
  - **Sync** all selected items to the active target note
  - **Send to another note…** (auto-links frontmatter if needed)
  - **Recolor** all selected marks using the 5 flat color dots
  - **Copy jump links** as a Markdown bullet list
  - **Delete** selected marks from PDFNexus (with confirmation dialog; synced note content is untouched)

---

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| Frontmatter property name | `related pdf` | Property written to linked notes (supports Dataview/Bases; change to `related_pdf` if preferred). |
| Default note folder | *(PDF folder)* | Folder for newly created linked notes (with native folder autocomplete). |
| Annotations section heading | *(blank)* | Optional heading under which synced callouts are inserted. Blank appends directly. |
| Image excerpts folder | `PDFNexus Assets` | Folder for cropped PNG excerpts (with native folder autocomplete). |
| Include native PDF page link | `ON` | Include `[[file.pdf#page=N|p.N]]` alongside the `obsidian://pdf-nexus` deep link. |
| Auto-sync new annotations | `ON` | Automatically append new marks to the active linked note. |
| Open linked notes in split pane | `ON` | Open notes beside PDFNexus instead of replacing the current tab. |
| Open PDF files in PDFNexus automatically | `OFF` | Redirect PDFs opened in Obsidian's default viewer to PDFNexus. |
| Default highlight color | `Yellow` | Initial highlight/underline color. |
| Default zoom | `1.25` | Initial zoom factor for newly opened PDFs. |
| Show sidebar by default | `ON` | Show the Linked Notes & Annotations sidebar on open. |

---

## Data & Deletion Behavior

- Annotations and per-PDF reading state are stored locally in the plugin's `data.json`.
- **Renaming / moving** a PDF or linked note automatically updates stored paths and links.
- **Deleting a PDF** removes its internal annotation record from `data.json`, while **already-synced Markdown callouts, frontmatter properties, and saved PNG screenshots are kept intact** so your notes are never broken.
- **Deleting a linked note** removes only that note's link entry from `noteLinks`; PDF annotations remain intact.

---

## Installation

### Manual

1. Copy `main.js`, `manifest.json`, and `styles.css` into `<your-vault>/.obsidian/plugins/pdf-nexus/`.
2. Reload Obsidian and enable **PDFNexus** under **Settings → Community plugins**.

> **Note for Community Plugin submission:** Obsidian requires the local plugin folder name to match the lowercase `id` in `manifest.json` (`pdf-nexus`).

## Development

```bash
npm install
npm run build
npm run lint
```

## License

MIT
