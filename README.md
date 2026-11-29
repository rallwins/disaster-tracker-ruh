# DisasterWatch

A disaster map (NASA EONET and USGS) with Android and iOS apps that send a push
notification when something happens within 250 km of the watched location.

| Folder | What it is |
| --- | --- |
| `index.html` | The map. Works as a web page and is the UI of both apps |
| `mobile/` | Android and iOS apps (Capacitor) |
| `server/` | Checks the feeds and sends push notifications through Firebase |

The server exists because phones stop apps running in the background. Pushes
arrive even when the app is closed.

## Setup

### 1. Firebase

1. Create a project at <https://console.firebase.google.com>.
2. Add an **Android** app with package `edu.decoriyans.app`. Save
   `google-services.json` to `mobile/android/app/`.
3. Add an **iOS** app with bundle ID `edu.decoriyans.app`. Save
   `GoogleService-Info.plist` to `mobile/ios/App/App/`. The Xcode project already refers to it.
4. For iOS pushes, create an APNs key in your Apple Developer account and upload it
   under Project settings > Cloud Messaging.
5. Under Project settings > Service accounts, generate a private key and save it as
   `server/service-account.json`.

These files are git-ignored. Never commit the service account key.

To use another app ID, change it in `mobile/capacitor.config.json`,
`mobile/android/app/build.gradle`, the Java package and `strings.xml` under
`mobile/android/app/src/main/`, and the Xcode project. Do this before adding the
Firebase apps: an ID cannot change after release.

### 2. Server

Needs Node 24 or newer.

```sh
cd server
npm install
cp .env.example .env
npm test
npm start
```

Host it somewhere always on, with HTTPS and a persistent disk for `data/`. Run one
instance only. `GET /healthz` returns `"ok": false` if a feed has been down for 30 minutes.

Set `PUSH_LOG_ONLY=1` to try it without Firebase.

### 3. Apps

Put the server's HTTPS address in `mobile/mobile.config.json`, then:

```sh
cd mobile
npm install
npm run sync       # run again after any change to index.html
npm run android    # needs Android Studio
npm run ios        # needs a Mac with Xcode
```

In Xcode, choose your team under Signing & Capabilities. Pushes need a paid Apple
Developer account and a real iPhone.

### 4. Check it

On a phone: tap **Use My GPS**, then **Enable Alerts**, then **Test 250km Alert**, and
lock the phone. The notification arrives about five seconds later.

## How alerts work

- Earthquakes of M2.5+ are checked every minute, other events every 10 minutes. The feeds
  themselves can lag, so this does not replace official emergency warnings.
- Each event alerts a phone once. More than three new events together become one summary.
- With **Use My GPS**, the zone moves to the phone's position whenever the app is opened.
  It does not track the phone in the background.
- Only events updated in the last 30 days (earthquakes: 7) trigger alerts.
- The server stores a push token and a location rounded to about 1 km. Turning alerts off deletes both.
