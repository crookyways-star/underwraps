# UnderWraps

A private Christmas gift exchange built with vanilla HTML, CSS and JavaScript, one Node.js function on Vercel, and PostgreSQL on Supabase. Each person maintains a wishlist. Others can reserve gifts without revealing the buyer or reservation status to the owner.

## Deploy to Vercel Hobby

1. **Install the Supabase migration first.** In your existing project's **SQL Editor → New query**, paste the full contents of [db/001_underwraps.sql](db/001_underwraps.sql) and click **Run** as the database owner. It expects the seven tables listed in the project brief in the public schema, UUID profile and wishlist item IDs, numeric price, text hashes and image URLs, and timestamp columns. Auxiliary IDs may be UUIDs or generated integers. The migration adds constraints, indexes, one revocation table, and server-only functions in one transaction. If existing rows violate a constraint, the transaction rolls back. Examine the reported constraint and resolve the conflicting data before rerunning. Leave RLS enabled. The Supabase Data API must be enabled for the public schema.
2. **Push this checkout to GitHub.** From the project directory, review and push the listed application files to the configured remote, `crookyways-star/underwraps`. If the repository uses protected branches, merge through its normal pull-request process.

   ```sh
   git add .gitignore .env.example README.md api db package.json package-lock.json public scripts server tests vercel.json
   git diff --cached --stat
   git commit -m "Build private UnderWraps Christmas exchange"
   git push origin main
   ```

3. **Connect the existing Vercel project.** Under **Settings → Git**, connect the repository with production branch `main`. For a new project, use **Add New → Project** and import that repository on your Hobby account. Use the repository root, **Other** framework preset, **Node.js 24.x**, default npm install, build command `npm run build`, and output directory **public**. The checked-in [vercel.json](vercel.json) provides the static output, security headers and function configuration.
4. **Verify the existing Production environment variables.** Use the Supabase project origin for `SUPABASE_URL`, the server secret key for `SUPABASE_SECRET_KEY`, and the existing stable, random `APP_SECRET` of at least 32 bytes. Keep every value server-only. If setting up a new exchange with no secret yet, generate one with `openssl rand -hex 32`. Changing this value on a running exchange invalidates existing credential hashes. Use a separate database and secrets for previews that need working authentication. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
5. **Deploy the commit.** If Git integration already built it, verify that the current Production deployment points to that commit. Otherwise select **Deploy** or redeploy after updating the environment. Open the production HTTPS URL. The static app calls the same-origin `/api/exchange` function. Only `public/` is the static output. [Vercel Node.js functions](https://vercel.com/docs/functions/runtimes/node-js)
6. **Issue invitations** from a trusted local computer using the commands below. Distribute each code privately to one person. Have participants use the same production hostname and browser each time.

## Local setup and private administration

Install Node.js 24. In the repository root run:

```sh
npm ci
cp .env.example .env.local
chmod 600 .env.local
```

Fill in the three values in the ignored `.env.local` using a local editor. Use the same application secret and Supabase project as the target deployment. To run the app locally against a separate development Supabase project, apply the same migration there and set its credentials, then run `npm run dev` and open `http://localhost:3000`. Device cookies are scoped to the host. Use development-only codes on localhost.

```sh
# Print eight new four-digit codes, including leading zeroes when generated.
npm run admin -- generate 8

# Find the registered person's profile UUID.
npm run admin -- people

# Revoke the old browser and all sessions after verifying the person's identity.
npm run admin -- reset-device PROFILE_UUID
```

The CLI prints each newly generated code once. Retain and distribute it privately. It uses cryptographic randomness and a database uniqueness check. Resetting a device authorizes one new browser to bind using the **original code**. The database stores keyed hashes, so the CLI cannot recover a forgotten code. No administrative actions are exposed through the web application.

## Sessions and privacy

- First use of an unclaimed invitation binds its code, name, emoji, and browser credential in one transaction. A claimed code only opens on its registered browser. Anyone who receives an unused invitation can claim it, so distribute codes individually.
- The persistent device credential and session token use host-only, Secure, HttpOnly, SameSite=Strict cookies. Sessions expire after 12 hours. Each successful login rotates the session and returns a CSRF token held only in page memory. Opening or reloading the app requires code entry, even when a browser restores its cookies. Moving between screens within the app preserves the session. On the personal Wishlist screen, select **Christmas 2026** to open account controls and sign out.
- PostgreSQL tracks sign-in attempts in 15-minute windows with limits of 12 per IP, 6 per code and 48 across the exchange. All login submissions, including registration completion, count. The global limit bounds distributed guessing of short codes. Preview and upload calls have separate account limits.
- The server derives the actor from the verified session. Owner queries never join reservation records. Shopper queries return only available, reserved by you, or locked. A database constraint permits one reservation per item. A composite foreign key ties it to the actual owner. Owners cannot reserve their own gifts.
- Every authenticated action requires a matching request origin, valid session, bound device, and CSRF token. Anonymous and authenticated Supabase browser roles lack direct table and application RPC privileges. The organizer running the database has privileged access.

## Import a wishlist

Choose **Wishlist → + → Import list**. Paste one gift per line, or choose a TXT, PDF, DOCX or Word 97–2003 DOC file up to 5 MiB. The browser reads the document locally. Text-based PDFs support up to 30 pages. For image-only scans, copy the text with your phone’s text recognition and paste it. For older or encrypted Word documents, export an unlocked DOCX first.

Use one bullet per item. Include a link on the same line or the line below. Put notes after a spaced dash or on a separate line beginning with **Notes:**. The review screen lets you edit names, links and notes, skip items, and check possible duplicates. Confirming sends the selected gifts to the app and requests previews for their product links. Keep the screen open until saving finishes. If a save fails, the review keeps the remaining gifts for correction.

## Product images

The server tries Open Graph, structured Product JSON-LD, and the accessible Amazon product image. Retailers including Amazon and Walmart may block automated access. Users can supply a JPEG, PNG or WebP up to 2 MiB or save a gift without an image. Network retrieval restricts URL schemes and ports, validates DNS addresses at connection time and rechecks redirects. Previews use bounded downloads and a time limit.

Uploads and remote images are decoded, resized and re-encoded to WebP, stripping source metadata. Images are stored in the existing image_url text column as bounded data URLs. No public storage bucket or paid preview API is needed. A list supports 50 gifts, each with an image of at most 48 KiB before base64 encoding. Prices are displayed in USD.

## Verification

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

The first suite covers HTTP authorization, owner-response privacy, persistent attempt limits, registration, device reset, image handling, and the migration on an isolated embedded PostgreSQL database. The browser suite runs the production HTTP handler and SQL functions with three separate browser profiles, including adding a photo, reserving and releasing a gift, and deleting it. Tests need no production credentials. To use an existing Chromium executable, set `CHROMIUM_PATH` for the browser test.

For a production smoke test, generate separate invitations for three people or test profiles. Use independent browsers at the production hostname. Add a gift as the first person, reserve it as the second, and confirm it is locked for the third. Reopen the owner's list to verify it only contains gift details. Try the first person's claimed code on an unregistered browser and verify access is denied. Supabase and Vercel production connectivity are verified only after deploying with the real project credentials.
