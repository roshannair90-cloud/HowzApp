# HowzApp 💬

A private chat app for exactly **two people**. You can send text, photos, videos, GIFs and voice notes.
Everything is **end-to-end encrypted** with a shared key that only the two of you know.

It's free to run: the app is hosted on **GitHub Pages** and the data is stored on **Supabase's free plan**.

---

## One-time setup (about 10 minutes)

### Step 1: Set up the database (Supabase)
1. Open your project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. In the left sidebar, click **SQL Editor** (the `>_` icon), then **+ New query**.
3. Open [`supabase/setup.sql`](supabase/setup.sql) in this repository, copy **all** of it, paste it in and click **Run**.
   It should finish with **"HowzApp database is ready ✅"**.
4. Click **Authentication**, then **Sign In / Providers**:
   - Turn **"Allow new users to sign up"** to **OFF**. HowzApp creates its two accounts itself, so this
     stops anyone else from creating an account.
   - Under **Email**, keep **"Confirm email"** **OFF**.
   - Click **Save**.

### Step 2: Turn on the website (GitHub Pages)
1. In this repository, go to **Settings**, then **Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**, **Branch** to `main`
   and the folder to `/ (root)`, then click **Save**.
3. Wait about a minute. Your app will be at **https://roshannair90-cloud.github.io/HowzApp/**

> GitHub Pages is free only for **public** repositories. That's OK here: the code contains no secrets.
> Your messages are not in the code. They are encrypted in your database.

### Step 3: Create your accounts
1. **Person 1** opens the app link, chooses a username and password, and creates the **shared key**.
   Tap 🎲 if you want the app to generate a strong one.
2. Person 1 sends the link and the key to **Person 2**. The app has a share button for this.
3. **Person 2** opens the link, taps **Join with key**, enters the key, and chooses their own username and password.
4. After that, sign-up is **locked**. No third person can ever join.

### Step 4: Install it on Android
Open the link in **Chrome**, tap **⋮**, then tap **Add to Home screen** (or **Install app**).
HowzApp then opens full-screen like a normal app.
On a computer, Chrome or Edge shows an install icon in the address bar.

---

## How to use it

| To do this | Do this |
|---|---|
| Send a photo, video or GIF | Tap 📎 |
| Record a voice note | With the message box empty, tap 🎤. Tap ➤ to send or 🗑️ to discard |
| React to a message | Long-press it (or right-click on a computer), or double-tap for ❤️ |
| Reply to a message | Swipe it to the right, or long-press it and choose **Reply** |
| Save a photo or video | Long-press it and choose **Save to device** |
| Turn on notifications | Tap **⋮**, then **Turn on notifications** (works while the app is open in the background) |
| See the key again | Tap **⋮**, then **Show shared key** |
| Check storage | Tap **⋮**, then **Storage used** (the free plan includes 1 GB) |
| Delete the chat | Tap **⋮**, then **Reset chat**. The other person has to agree |
| Forgotten password | On the login screen, tap **Forgot password?** and use the shared key |
| Start completely fresh | Tap **⋮**, then **Start over**. This deletes both accounts, all messages and the key |

**Limits:** photos are compressed automatically, videos can be up to 15 MB, GIFs up to 8 MB
and voice notes up to 2 minutes.

---

## Privacy and security
- Text, photos, videos and voice notes are **encrypted on your phone** (AES-256) using a key derived
  from your shared key. The server only stores scrambled data.
- The server never receives the shared key itself. It stores only a fingerprint of it, which is used
  to check joins and password resets. After **5 wrong guesses**, key checks lock for 15 minutes.
- The database allows only your two accounts to read anything.
- Some details are not encrypted: who sent each message, when it was sent, and emoji reactions.
- ⚠️ **Keep the shared key safe.** Anyone with the key and access to your database could read the chat.
  If **both** of you lose the key, the chat can't be recovered. A longer key (12 or more characters)
  is much stronger than a short one.

## Good to know about the free plan
- Supabase **pauses a free project after 7 days with no activity**. If that happens, open the
  Supabase dashboard and click **Restore project**.
- Storage is 1 GB. Use **Reset chat** to free it up.
- There are no push notifications when the app is fully closed. This is planned for v2.

---

## For developers
The app is plain HTML, CSS and JavaScript with no build step:

- `index.html`, `css/app.css`, `js/app.js`: the user interface and app logic
- `js/crypto.js`: key derivation (PBKDF2) and encryption (AES-GCM) using Web Crypto
- `js/config.js`: the Supabase URL and publishable key (both public by design)
- `supabase/setup.sql`: tables, row-level security, the two-person lock, and RPC functions
- `vendor/supabase.js`: supabase-js v2 (UMD build)
- `sw.js` and `manifest.webmanifest`: the files that make it an installable PWA

To run it locally, use any static server, for example `python3 -m http.server`. Then open `http://localhost:8000`.
