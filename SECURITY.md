# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately
through GitHub's Security Advisories: open the repository's **Security** tab and
choose **Report a vulnerability**. Include the affected version or commit, the
steps to reproduce it, and the impact you expect.

You should receive an acknowledgement within a few days. If the report is
confirmed, a fix and an advisory will be prepared and the reporter will be
credited unless they prefer otherwise.

## Scope

This is a local-first tool. The Python development server (`backend/server.py`)
binds to localhost and is not intended to be exposed to the public internet.
The static viewer can be deployed to any static host; reports about its
rendering, XSS, path handling, or the deploy packager are in scope. The
pipeline reads image metadata (EXIF/IPTC/XMP); parser crashes or entity
expansion in `backend/metadata.py` are in scope.
