# Speaking Frog

Speaking Frog is a Windows desktop voice assistant. Build it with `npm run desktop`, then double-click `Speaking Frog.exe`. The window opens in Microsoft Edge, listens on the device you choose, and answers with the signed-in ChatGPT account.

## Audio setup for a call

Press **Start listening** to capture the Windows default playback device directly. Set the caller app to play through that device (usually your headphones). Under **Audio**, the default Listen source is **Windows system audio (default output)**.

Set Speaking Frog **Speak** to **CABLE Input** and the caller app microphone to **CABLE Output**. Select your headphones under **Also hear it yourself on** to hear replies locally. **Stop session** releases the capture.

For capture through a virtual audio device instead, use these settings:

| Where | Setting |
| --- | --- |
| Call app speaker (output) | `CABLE Input (VB-Audio Virtual Cable)` |
| Call app microphone (input) | `CABLE Output (VB-Audio Virtual Cable)` |
| Speaking Frog **Listen** | `CABLE Output (VB-Audio Virtual Cable)` |
| Speaking Frog **Speak** | `CABLE Input (VB-Audio Virtual Cable)` |
| Speaking Frog **Also hear it yourself on** | Your headphones or speakers (optional) |

The call hears the bot only when the call app's microphone is `CABLE Output`. A call app left on "Default" uses the Windows default microphone, which is usually your real microphone. Press **Test voice** to play a test sentence through the Speak device.

Device choices, the resume, and the uploaded prompt are saved and come back the next time the app opens.

## Prompt

Speaking Frog loads `default-prompt.txt` from beside the executable when the window opens. Edit the file and reopen Speaking Frog to apply changes. The optional `{{interview_materials}}` marker places the résumé, job description and initial context within the instructions. Without the marker, Speaking Frog appends the materials.

Under **Interview context → Prompt**, use **View default prompt** to read the file or upload one or more `.txt` or `.md` files as a saved override. **Use default** switches back to the startup prompt.

## Project layout

The project holds two products: the desktop app and the Chrome caller.

| Folder | What it is |
| --- | --- |
| `app/` | Desktop app window (served by the helper, shown in Edge) |
| `helper/` | Local server on `127.0.0.1:8765`: ChatGPT sign-in, answers, speech |
| `desktop/` | Builds and launches `Speaking Frog.exe` |
| `native-host/` | Windows speech and system-audio programs used by the desktop app |
| `frog-extension/` | Browser extension that pairs a ChatGPT tab with the desktop app |
| `chrome/` | The Chrome caller, laid out exactly like its release package. See [chrome/README.md](chrome/README.md) |
| `tools/` | Developer audio diagnostics (`Check Chrome Audio.cmd`, `Begun Chrome.cmd`) |
| `scripts/` | Packaging scripts |
| `tests/` | Tests for everything above |
| `default-prompt.txt` | Startup prompt, bundled into the exe |

Not source (ignored, local only):

| Path | What it is |
| --- | --- |
| `vendor/whisper/` | Whisper speech-to-text program and model. Required to build the exe and for local transcription. It cannot be regenerated, so keep a backup |
| `chrome/.local/` | Test builds of the Windows audio host (`npm run build:audio`) |
| `chrome/prerequisites/` | Node.js installer and VB-CABLE driver bundled into the Chrome package |
| `dist/` | Built Chrome release zips |

## Development

Node.js 22 or newer is required. The other computer only needs the exe and Microsoft Edge.

| Command | Does |
| --- | --- |
| `npm test` | Runs all tests |
| `npm run desktop` | Builds `Speaking Frog.exe` |
| `npm run build:audio` | Builds the Windows audio host into `chrome/.local/` for the Windows audio tests. Without it those tests are skipped |
| `npm run package:chrome` | Builds `dist/Speaking-Frog-<version>-Windows-Setup.zip` from `chrome/`. Bump the version in `chrome/frog-caller-chrome/manifest.json` first; it won't overwrite an existing release |

The Windows audio tests run in their own lock namespace, so they pass even while a live Frog session holds VB-CABLE.

The helper stays on `127.0.0.1:8765`. ChatGPT tokens stay in Windows DPAPI storage and are not shown in the window.

## Answer model

In Settings under Voice, choose the answer model for the next reply. With no saved choice, the app starts in ChatGPT Instant (copy and paste). Open ChatGPT, select Instant and disable automatic switching if available. After the caller speaks, click Copy question + context, review the text in ChatGPT and send it. The clipboard includes interview materials and recent turns. Paste the response back into Speaking Frog and click Speak reply. Use Copy question only for later turns in the same chat. The app cannot verify the model selected in ChatGPT.

Automatic uses the connected plan's catalog and prefers the newest Sol model. The direct Instant plan option requires access to `chat-latest`. A failed request never switches to paid usage.

For separately billed API access, set the Windows environment variable `FROGVOICE_OPENAI_API_KEY` before starting Speaking Frog, keep ChatGPT connected, and select ChatGPT Instant (paid API key). The helper reads the key locally. Never put a key in the prompt. Model selection persists across restarts.

### Clipboard shortcuts

While waiting for a manual reply, enable Auto-copy new questions to replace the clipboard with each new question while Conversation is active and focused. Enabling it also copies the current question. Full context always requires a click. Returning to the window does not overwrite a reply you copied in ChatGPT.

Copy a response in ChatGPT and press Ctrl+V anywhere in Conversation. Press Enter to speak or Shift+Enter to insert a line break. Speak immediately when I paste a reply skips review for new replies and resets on reload. Only enable it if you are comfortable broadcasting pasted text to the call. The app does not poll the clipboard.

### Hands-free ChatGPT tab

1. In Edge or Chrome open the Extensions manager, enable Developer mode, choose Load unpacked and select the frog-extension folder beside the executable.
2. Open an existing conversation at https://chatgpt.com in that browser. Select Instant, disable automatic switching if offered, and keep the composer empty. Use a dedicated conversation with the context you want. A desktop ChatGPT window cannot host the extension.
3. In Speaking Frog choose Settings > Voice > ChatGPT Instant (browser or manual). Click Pair ChatGPT tab. Enter the eight digits in the extension popup on that conversation within two minutes.
4. Wait for the paired status and test with a non-sensitive question before using live audio. Only the question is sent. Replies play automatically through the selected speaker. Obtain permission before sharing call transcripts or playing synthetic speech.
5. Disconnect in Settings or reload the ChatGPT tab. Changing conversations requires pairing again. Keep both windows open. If the site changes its controls, a draft exists or a reply cannot be matched, check the tab and use manual mode.

The extension uses a paste event and reads the finished response in the paired tab. It does not request clipboard permissions, access browser cookies or store the pairing code. It cannot confirm which model the website actually used.

