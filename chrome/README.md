# Speaking Frog for Chrome

This folder is the source of the Chrome release package and is laid out exactly like it. Users start with **START HERE.txt**. Build the zip from the project root with `npm run package:chrome` (output in `dist/`).

Chrome derives the extension ID from the folder it is loaded from. Load and install from the extracted release package, not from this source folder, so that your installation and its call history keep their ID.

## One call at a time

Frog runs one call from one ChatGPT panel. Speech goes out through VB-CABLE only (**Speak through** CABLE Input, meeting microphone **CABLE Output**).

Run **Install Speaking Frog.bat** once to update the Windows helper. In ChatGPT click Frog and click **Start listening**. By default Frog hears **All computer audio**: the helper captures the Windows default playback device, so any browser, app or virtual machine is heard without sharing a screen. That device must be physical headphones or speakers, and other sounds are heard too.

### One meeting tab only

Set **Listen to** to **Connected meeting tab** and click **Connect Begun**. In the Begun profile click Frog on the meeting tab and click **Connect to ChatGPT**, or open the local page (see **Separate profiles.txt**). Verify the title and microphone before clicking **Start listening** in the chat panel.

Keep both panels open. The helper links them through a local Windows named pipe. A second ChatGPT panel or a second meeting is refused while a call is linked. The helper reserves VB-CABLE until pause or disconnect, so a second Frog session cannot play into the same cable. Begun tab audio stays in its profile for recognition. Chrome may process speech online. Get consent before transcription.

## Upgrading

Close Frog after the call and update the existing extension folder in place, which keeps the extension ID and local history. Run **Install Speaking Frog.bat** again, reload the extension in chrome://extensions and refresh ChatGPT. Repeat the installation if you move the folder.

The installer needs Node.js 22+ and Windows .NET Framework 4.x. It builds the helper in the current user's LocalAppData and registers it under HKCU for the extension ID derived from this folder.

## How a call works

1. In an existing chat at chatgpt.com, select a fast model, prepare your prompt and materials, and leave the message box empty. Click the frog on the Chrome toolbar and allow access to `https://chatgpt.com` if Chrome asks. Keep that conversation dedicated to the call.
2. Click **Allow audio**. The device check opens and immediately releases the microphone. **More settings** has the VB-CABLE device under **Speak through**, and **Test output** plays a short tone into it. Test before joining a call.
3. Leave **Listen to** on **All computer audio**. To hear a single tab, choose **Connected meeting tab** and connect it as described above.
4. Click **Start listening**. After three seconds of silence by default, the finalized question goes into the ChatGPT conversation. **Send now** sends what was heard so far without waiting. Frog waits for the completed answer, activates Read aloud, plays it into VB-CABLE and resumes listening after about two seconds of silence. Speech arriving during generation or playback is ignored.
5. **Who speaks the answers** can be switched at any time. With **Me**, Frog shows the answer, keeps listening and passes your real microphone into VB-CABLE, so the meeting microphone stays on **CABLE Output**. Your voice is not played back to you. With **Frog**, your microphone is closed.
6. **Stop call** ends capture and leaves the meeting open. If one ChatGPT reply fails, the reason appears in the conversation and Frog keeps listening. After two failures in a row, or an audio error, the call pauses until you click **Start listening** or **Resume listening**. With a Chrome sharing dialog as the source, **Pause listening** keeps the share open and **End sharing** releases it. Close the caller before changing ChatGPT conversations.

**Always on top** keeps the Frog window above other windows, including shared screens. It is on by default and needs the Windows helper from this version.

**Speak through** lists active VB-Audio Virtual Cable playback devices, including numbered driver names. Frog remembers your selection. Without one, it prefers **CABLE Input**, then **Speakers** on that driver, then **CABLE In 16 Ch**. A generic speaker or headphone cannot serve as the speech output. If Windows cannot open the cable, playback stops. Leave the Windows default devices on physical headphones. To check the driver without playing audio, run the registered helper with `--probe` followed by the full quoted playback name.

If the caller shows **Check tab**, click the frog again on the same conversation to retry.

No paid API key is used and no audio is saved. ChatGPT account limits, Chrome speech service availability, site control changes and network delays can affect calls. A reply that takes more than 100 seconds is skipped. Let participants opt in before using automatic transcription and synthetic speech.

## Tests

Build the local test helper from the project root with `npm run build:audio` and run `node --test tests/standalone-caller.test.js tests/native-audio.test.js tests/profile-bridge.test.js`.
