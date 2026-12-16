# Push-Nachrichten für den Liveticker KFV Barnim

Ein GitHub-Cronjob prüft alle 5 Minuten die Wettbewerbe von heute. Er schickt den Abonnenten Web-Push-Nachrichten zu
Spielbeginn, neuen Ergebnissen (Zwischenstand) und Endstand.

- `send.mjs`: liest die Wettbewerbe, vergleicht mit dem letzten Stand (`pushState`) und sendet an die Abos (`push`).
- `wertung.mjs`: Wertung wie im Liveticker und die Texte der Nachrichten.
- `.github/workflows/push.yml`: Zeitplan (alle 5 Minuten) und Wachhalten (GitHub schaltet Zeitpläne nach 60 Tagen ohne Änderung ab).

Secrets (Settings → Secrets and variables → Actions):

- `FIREBASE_SA`: Schlüssel des Firebase-Dienstkontos (ganze JSON-Datei)
- `VAPID_PRIVATE`: privater Push-Schlüssel (der öffentliche steht in `send.mjs` und in der `index.html` des Livetickers)

Von Hand testen: Reiter **Actions** → „Push-Nachrichten“ → **Run workflow**.
