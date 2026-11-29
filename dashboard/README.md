# CodeRuler dashboard

Private dashboard for CodeRuler reports. It stores imported reports in SQLite and runs as one container. There is no login. Keep it on a private network.

## Run

From this directory:

```sh
docker compose up --build -d
```

Open <http://127.0.0.1:3000>.

## Run the published image

Release tags publish the image to GitHub Container Registry:

```sh
docker run --rm -p 127.0.0.1:3000:3000 -v dashboard-data:/data ghcr.io/alex-dbs/coderuler/dashboard:v1.10.0
```

## Import a report with curl

Create a report file:

```sh
coderuler check . --report coderuler-report.json
```

Send it to the API:

```sh
curl -i \
  -F 'repository=team/alpha' \
  -F 'report=@coderuler-report.json' \
  http://127.0.0.1:3000/api/reports
```

The request uses `multipart/form-data` with one `repository` text field and one `report` file.

A new report returns `201`:

```json
{"reportId":1,"repositoryId":1,"duplicate":false}
```

If you import the same file again for the same repository, the API returns `200` with `duplicate: true` and the existing IDs. It does not add checks or change the import time. The same file under another repository is a new report.

Limits: 25 MiB per report file and 26 MiB per request.
