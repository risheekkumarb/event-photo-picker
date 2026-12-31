# Event Photo Picker

A mobile-first web app for browsing event photos stored in **Google Drive** and copying selected favorites into a destination folder — without requiring family or guests to sign in to Google.

Pre-configured for **Seemantham** (`Seemantham_All_Photos`) and reusable for any future event via **Admin / Uploader Mode**.

---

## Features

- **Password-Protected Events**: Guests enter an event password (or open a shareable `?event=seemantham` link + password) to unlock that event only.
- **Dual-Folder Navigation**: Switch effortlessly between **All Photos** (Source) and **Selected Folder** (Destination), including nested subfolders and breadcrumbs.
- **Safe Copy Mode**: Originals in the Source folder are never modified or deleted. Removing a photo in the Selected tab only moves the copy to Drive Trash.
- **Mobile-First Gallery & Lightbox**:
  - Fast batched thumbnail loading designed for 800+ high-resolution DSLR photos (works even on 100% private Drive folders).
  - Full-screen swipeable Lightbox with 2× zoom, next/previous preloading, and one-tap **Copy to Selected**.
  - Duplicate awareness: already-copied photos display a green `✓ Selected` badge and can be filtered (*All* · *Not Selected* · *Selected*).
- **Admin & Uploader Mode**:
  - Add or edit events by pasting Google Drive folder links (with live folder verification and one-click auto-creation of a `<Event>_Selected_Photos` folder).
  - Generate one-tap shareable event links.
  - Upload photos directly from phone or computer into an event's Source folder (or create subfolders).
- **Interactive Demo Mode**: Preview the full app immediately before connecting Google Apps Script.

---

## 3-Minute Setup Guide

### Step 1: Deploy the Google Apps Script Backend
1. Go to [script.google.com](https://script.google.com/) signed in as the Google account that owns your Drive folders (`b.risheekkumar@gmail.com`).
2. Click **New Project** and name it `Event Photo Picker Backend`.
3. Replace the contents of `Code.gs` with the code from [`apps-script/Code.gs`](apps-script/Code.gs).
4. In the left sidebar of Apps Script, click **Services (+)** → select **Drive API** (v3) → click **Add**.
5. At the top of `Code.gs`, update:
   - `DEFAULT_ADMIN_PASSWORD` (your private Admin password)
   - `INITIAL_EVENTS[0].password` (the Seemantham selector password you'll share with family)
   > `Seemantham_All_Photos` (`131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s`) is already pre-filled! On first run, `Code.gs` automatically creates a sibling `Seemantham_Selected_Photos` folder in Google Drive (or you can paste your own folder ID).
6. Select **`authorizeDrive`** in the top function dropdown and click **Run** to approve Google Drive access.
7. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Click **Deploy**, authorize Google Drive access when prompted, and copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).

### Step 2: Connect the Frontend
Open [`js/config.js`](js/config.js) and paste your Web App URL into `apiUrl`:
```js
export const APP_CONFIG = {
  appName: 'Event Photo Picker',
  apiUrl: 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec',
  ...
};
```
Commit and push to GitHub (or paste the URL directly in the app's setup drawer to test immediately in your browser).

### Step 3: Host Free on GitHub Pages
1. Open your GitHub repository **Settings → Pages**.
2. Under **Build and deployment**, select **Deploy from a branch**, branch `main`, folder `/ (root)`, and click **Save**.
3. Your app will be live at `https://<your-username>.github.io/event-photo-picker/`.
4. Share `https://<your-username>.github.io/event-photo-picker/?event=seemantham` + the event password with family!

---

## Project Structure

```text
event-photo-picker/
├── index.html              # Mobile-first SPA entry
├── css/styles.css          # Editorial light/dark responsive theme
├── js/
│   ├── config.js           # Backend Web App URL & tuning
│   ├── app.js              # Router & bootstrap
│   ├── api.js              # Apps Script client + batched thumbnail loader
│   ├── demo.js             # Built-in interactive Demo Mode
│   ├── state.js            # Session & UI state
│   ├── utils.js            # Sorting, formatting, clipboard, toasts
│   └── views/
│       ├── gate.js         # Password Gate (Selector + Admin)
│       ├── gallery.js      # Dual-folder gallery & batch copy/remove
│       ├── lightbox.js     # Touch-swipe HD preview & zoom
│       └── admin.js        # Event manager & multi-photo uploader
└── apps-script/
    ├── Code.gs             # Google Drive v3 backend bridge
    └── appsscript.json     # Optional Apps Script manifest
```
