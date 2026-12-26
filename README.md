# Council of foods

![Council of Foods](https://github.com/Nonhuman-Nonsense/council-of-foods/blob/main/client/public/council-of-foods-preview.jpeg?raw=true)

Welcome to the Council of Foods!

A political arena for foods to discuss the broken food system. Here, you, as a human participant, can listen, engage, and contribute to the discussions. The foods are prompted on different knowledges and ethical guidelines using the AI Language model GPT from Open AI.

Our council members represent a diverse spectrum of food origins and ethical viewpoints, including mass-produced, locally grown, genetically modified, processed, fair trade, affordable, and organic foods. Each member brings their own unique eco-social impacts and ethical guidelines to the table, informed by their distinct backgrounds. Join the discussion on what actions need to be taken to form a locally and globally sustainable food system!

## Visit Council of Foods

The project (the code in this repo) is live on [council-of-foods.com](https://council-of-foods.com)

## Who made this?

<a href="https://nonhuman-nonsense.com/"><img src="https://github.com/Nonhuman-Nonsense/council-of-foods/blob/main/logo_nonhuman_nonsense.gif?raw=true" width="120" /></a>

The project is an initiative by art & design collective [Nonhuman Nonsense](https://nonhuman-nonsense.com/) developed in collaboration with [Studio Other Spaces](https://studiootherspaces.net/), [In4Art](https://www.in4art.eu/), [Elliot Cost](https://elliott.computer/), [Albin Karlsson](https://www.polymorf.se/) and others.

[@nonhuman-nonsense](http://instagram.com/nonhuman_nonsense)

Council of Foods is part of [The Hungry EcoCities project](https://starts.eu/hungryecocities/), part of the [S+T+ARTS](https://starts.eu/) programme, and has received funding from the European Union’s [Horizon Europe research and innovation programme under grant agreement 101069990](https://cordis.europa.eu/project/id/101069990).

<a href="https://cordis.europa.eu/project/id/101069990"><img src="https://github.com/Nonhuman-Nonsense/council-of-foods/blob/main/logos_eu-starts-black.webp?raw=true" width="500" /></a>


---

# Developer instructions

The app has three parts: the client, the server, and (for physical installations) the talk-button stack in [`button/`](button/).

The client is built on React, and the server on Node.js. They communicate via a Socket.io websocket.

See [Server Documentation](server/README.md) for detailed backend instructions and testing modes.

For physical installations — unattended museum kiosks and presented screenings alike — see
[MUSEUM.md](MUSEUM.md) (app mode, button bridge, staff setup).

For how the live client survives socket drops without lost input, deadlocks, or crashes — and
the pattern any new client-driven socket action should follow — see
[RESILIENCE.md](RESILIENCE.md).

For the testing philosophy — what deserves a test, at what level, and what to delete — see
[TESTING.md](TESTING.md).

### Reading diffs of the prompt files

The prompts in [`shared/prompts/`](shared/prompts/) are JSON, and JSON strings cannot contain
literal newlines — each prompt is stored as one very long line, so `git diff` shows an edited
prompt as a single unreadable change. The repo ships a textconv filter that renders these files
as flattened `path: value` lines with multi-line strings expanded, purely for diffing.
`.gitattributes` is committed, but the driver itself has to be registered once per clone:

```
git config diff.jsonprompt.textconv scripts/json-prompt-textconv.py
```

After that `git diff`, `git show` and `git log -p` on those files are readable. Two caveats:
`--stat` still counts raw lines, and these diffs are for reading only — `git apply`, `git add -p`
and merge conflict resolution still operate on the raw JSON.

### Building

During development, to enable automatic reload on changes

```
cd client
npm i
npm run dev
```

simultaniously in another terminal instance

```
cd server
npm i
npm run dev
```

you should then have the app at [http://localhost:5173](http://localhost:5173) (Vite), proxied to the server on port 3001.

Set `PORT` in `server/.env` to run multiple checkouts side by side (e.g. `PORT=3002` → server 3002, Vite 5174). Docker/production still use port 3001 unless overridden at deploy time.


## Release docker images

From the `server/` folder:

```
npm run release                     # build and push all images
npm run release -- logiqs forest    # only these
npm run release -- --no-push        # only build, to check that it works
```

The images are built on your machine from the code on GitHub, so push and merge first; it doesn't matter which branch you have checked out. Nothing is pushed unless every build succeeds. Pushing needs a `docker login`. The images and their branches are listed in [server/scripts/release.mjs](server/scripts/release.mjs).

To build the code you have checked out instead:

```
npm run docker -- test
npm run push -- test
```

## Database example

The server uses MongoDB to store council meetings, this needs to be running locally for development.

Run MongoDB locally for development, on the same image tag production uses (`mongo:9.0` in the server compose file):

```
docker run -d --name council-mongo --restart unless-stopped -e MONGO_INITDB_ROOT_USERNAME=mongoadmin -e MONGO_INITDB_ROOT_PASSWORD=secret -p 127.0.0.1:27017:27017 -v council-mongo-data:/data/db mongo:9.0
```

The named volume `council-mongo-data` keeps the data when the container is recreated. When production moves to a new tag, pull it and recreate the container with the command above, on that tag. Don't use the untagged `mongo` image: it pulls the newest major version, so local drifts ahead of production.

## Converting transparent videos

To convert transparent videos into web compatible formats, use this tool:

https://rotato.app/tools/converter

### Licence

This work is licensed under a
[Creative Commons Attribution-NonCommercial 4.0 International License][cc-by-nc]

[![CC BY-NC 4.0][cc-by-nc-image]][cc-by-nc]

[cc-by-nc]: https://creativecommons.org/licenses/by-nc/4.0/
[cc-by-nc-image]: https://licensebuttons.net/l/by-nc/4.0/88x31.png
[cc-by-nc-shield]: https://img.shields.io/badge/License-CC%20BY--NC%204.0-lightgrey.svg
