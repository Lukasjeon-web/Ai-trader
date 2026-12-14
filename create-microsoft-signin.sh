#!/usr/bin/env bash
# Creates the Microsoft sign-in (Entra app registration) for the Spark & Co site.
# Run it in Azure Cloud Shell (Bash), with your site address:
#   bash create-microsoft-signin.sh https://spark-co.onrender.com
set -euo pipefail
SITE="${1:?Give your site address, e.g. https://spark-co.onrender.com}"
SITE="${SITE%/}"

APP_ID="$(az ad app create --display-name "Spark & Co" --sign-in-audience AzureADMultipleOrgs \
  --web-redirect-uris "${SITE}/auth/microsoft/callback" "http://localhost:3000/auth/microsoft/callback" \
  --query appId --output tsv)"
# Read-only Microsoft Graph permissions: User.Read, Mail.Read, Calendars.Read, Chat.Read,
# offline_access, openid, profile, email.
az ad app permission add --id "$APP_ID" --api 00000003-0000-0000-c000-000000000000 --api-permissions \
  e1fe6dd8-ba31-4d61-89e7-88639da4683d=Scope 570282fd-fa5c-430d-a7fd-fc8dc98a9dca=Scope \
  465a38f9-76ea-45b9-9f34-9e8b0d4b0b42=Scope f501c180-9344-439a-bca0-6cbf209fd270=Scope \
  7427e0e9-2fba-42fe-b0c0-848c9e6a8182=Scope 37f7f235-527c-4136-accd-4a02d197296e=Scope \
  14dad69e-099b-42c9-810b-d002981feec1=Scope 64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0=Scope \
  --output none 2>/dev/null || echo "(Permissions will be requested when people sign in.)"
SECRET="$(az ad app credential reset --id "$APP_ID" --display-name spark-site --years 2 --query password --output tsv)"

echo ""
echo "Add these two values in Render (your service > Environment):"
echo "  MS_CLIENT_ID      = ${APP_ID}"
echo "  MS_CLIENT_SECRET  = ${SECRET}"
