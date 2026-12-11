# Antigravity Swarm Controls

One Windows extension for the **Antigravity app and Antigravity IDE**. Connect providers to the built-in chat, choose a model and thinking effort for new Swarm workers, and open the board for the current conversation. Both hosts use the same local provider catalog and worker defaults.

## Install

Download the VSIX and `install.ps1` from the [private releases](https://github.com/tienthanh1993/antigravity-swarm-controls/releases). Install Node.js 22.13 or later and the Antigravity CLI (`agy`). Close the standalone Antigravity app before installing its adapter. In PowerShell, from the folder containing the two downloads, run:

```powershell
.\install.ps1
```

Setup detects which products are installed. Use `-Target App`, `-Target IDE`, or `-Target Both` to choose. The app works independently of an IDE installation. In the IDE you can also use **Extensions → Install from VSIX**, followed by **Antigravity: Set Up Native Swarm Integration** in the Command Palette. Reopen the app or reload the IDE when your current workers have finished. If upgrading from the separate **Swarm Board for Antigravity IDE** extension, uninstall that old Preview extension to release its board command.

## Open the controls

| | Antigravity app | Antigravity IDE |
| --- | --- | --- |
| Providers | Chat header **+ → Custom Providers** | **Custom Providers** in the status bar, chat actions, or Command Palette |
| Model and effort | **Custom Providers → Swarm Models** | **Swarm Models** next to **Swarm Board** |
| Current chat’s board | Chat header **+ → Swarm** | **Open the Swarm UI** in the chat opens Jetski Preview |

Choose **ChatGPT / OpenAI**, **Claude**, **Gemini**, **DeepSeek**, or **Custom endpoint**. Enter a provider API key or use the available account option. **Continue with ChatGPT** uses browser authorization, plan consent and the models returned for that account. Claude connects to Anthropic’s API with a key. OpenRouter is an optional connection method. Google account sign-in uses the host's account menu in the app and its native sign-in command in the IDE.

Start with **Custom Providers** to add your first connection and discover its models. A fresh install adds zero custom models to the built-in picker. An upgrade uses your existing local connections, model IDs and worker defaults.

To import a local JSON catalog during setup, supply its path, a provider label and its request endpoint. For example, replace the sample values below with your own.

```powershell
.\install.ps1 -CatalogPath .\models.json -ProviderLabel "My provider" -Endpoint "https://provider.example/v1/responses" -ApiFormat responses
```

The file contains a `models` array with a `slug` or `id` per entry. The importer reads optional display names, context and output limits, input modalities and reasoning efforts from the file. It adds missing models to the local connection. Enter credentials in **Custom Providers**. Worker changes apply the next time Antigravity starts a worker.

The adapter checks the installed app layout before making a version-specific backup. After a product update, run setup again. To restore the app, run `node adapter/scripts/deploy.mjs --restore` from the extracted extension directory while the app is closed. Use `node adapter/scripts/ide.mjs restore` to restore the IDE integration. The native hook and settings pane can be removed with `agy plugin uninstall swarm-chat-actions`.

## Build and verification

```powershell
npm ci
npm --prefix adapter ci
npm --prefix adapter/gateway ci
npm run build
npm --prefix adapter/gateway run build
npm test
npm --prefix adapter test -- --maxWorkers=3
npm --prefix adapter/gateway test
npm --prefix adapter run test:integration
npm run package
npm run test:package
```

GitHub Actions runs the Windows build and tests on pushes and pull requests. It uploads the VSIX as a workflow artifact and attaches it and the optional installer to a private release on a matching version tag. See [build history](https://github.com/tienthanh1993/antigravity-swarm-controls/actions/workflows/build.yml).
