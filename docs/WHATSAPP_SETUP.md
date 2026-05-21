# WhatsApp Cloud API setup (per tenant)

Each tenant needs their own Meta WhatsApp Business Cloud API registration. Our platform serves their messages, but Meta owns the phone-number relationship.

This guide is what we walk every new tenant through during onboarding.

## Prerequisites for the tenant

- A **dedicated phone number** that is NOT currently registered on WhatsApp / WhatsApp Business app
  - If the number IS on WhatsApp, they must delete the WhatsApp account first
  - Number can be a SIM card OR a virtual number (e.g. from Twilio) that can receive SMS/voice for OTP verification
- A **business email** (e.g. `info@yourbusiness.co.id`)
- The business's legal entity name + tax info (for Meta verification later)
- ID/passport for the person setting up the account

## Step 1 — Create a Meta Business Account

1. Go to https://business.facebook.com/
2. Create a Business Account using the tenant's business email
3. Add the business legal name, address, phone number

## Step 2 — Create a Meta Developer App

1. Go to https://developers.facebook.com/
2. **My Apps** → **Create App** → choose **Business** type
3. App name: e.g. `<tenant>-whatsapp` (internal only)
4. Link to the Business Account from Step 1
5. After creation, in the app dashboard → **Add Product** → **WhatsApp** → **Set up**

## Step 3 — Add the tenant's phone number

1. In the WhatsApp product → **Configuration**
2. Under **Phone numbers**, click **Add phone number**
3. Enter the dedicated number from prerequisites
4. Meta sends OTP via SMS or voice — enter the code
5. The number is now registered and shows a `phone_number_id` (long numeric string)

> 📝 **Copy this `phone_number_id`** — this is what our platform uses to route inbound messages to this tenant.

## Step 4 — Generate a permanent access token

The default token Meta gives you is a 24-hour test token. We need a permanent one.

1. In **Business Settings** (business.facebook.com → Settings)
2. **Users** → **System Users** → **Add** → name it `halo-syntia-system-user`, role: Admin
3. **Generate New Token** for this system user:
   - App: the app from Step 2
   - Expiration: **Never**
   - Permissions: `whatsapp_business_management`, `whatsapp_business_messaging`
4. Copy the long token that appears (starts with `EAAG...`). **Save it securely — Meta only shows it once.**

> 🔐 **Copy this `access_token`** — paste it into the tenant's row in our admin. It will be AES-256-GCM encrypted before storage.

## Step 5 — Assign the phone number to the system user

1. In Business Settings → **System Users** → select `halo-syntia-system-user`
2. **Add Assets** → **WhatsApp Accounts** → select the WhatsApp Business Account
3. Grant **Full control**

## Step 6 — Configure the webhook

1. Back in the App Dashboard → **WhatsApp** → **Configuration**
2. Under **Webhook**, click **Edit**
3. Callback URL: `https://halo.syntegra.co.id/webhook`
4. Verify token: the value of `WEBHOOK_VERIFY_TOKEN` env var on our server
5. Click **Verify and save** — should succeed instantly
6. **Subscribe** to the `messages` webhook field

That's it on Meta's side. Now our platform receives inbound messages from this tenant's number.

## Step 7 — Register the tenant in our admin

1. Log in to https://halo.syntegra.co.id/admin/login
2. **+ Tenant Baru** → fill the form:
   - **Business name**: tenant's legal/brand name
   - **Slug**: short kebab-case identifier (e.g. `bina-ilmu`)
   - **Industry template**: pick the closest fit (template defaults auto-load if Knowledge Pack is left blank)
   - **WhatsApp phone_number_id**: from Step 3
   - **WhatsApp permanent access token**: from Step 4
   - **Webhook verify token**: same `WEBHOOK_VERIFY_TOKEN` value we configured at the platform level
   - **Staff directory JSON**: array of `{phone, name, role, office_area}` objects
   - **Area routing JSON**: object mapping area → staff phone
3. Save.

## Step 8 — Verify end-to-end

1. From a personal WhatsApp, send a message to the tenant's registered number
2. Within a few seconds, the bot should reply
3. In Railway logs you should see:
   - `webhook` POST received
   - `tenant.resolve` succeeded (matched by `phone_number_id`)
   - `handler.customer` ran
   - Outbound `whatsapp.graph` 200
4. In admin → tenant → **Messages**, you should see the conversation logged

If it doesn't work, check:
- The number ISN'T registered on regular WhatsApp / WA Business app
- The `phone_number_id` matches exactly (no extra spaces)
- The access token is permanent (not the 24h test token)
- The system user has the phone number assigned
- Our webhook verification succeeded earlier

## Step 9 — Verify the business (production messaging)

In **test mode**, Meta limits the bot to message only 5 pre-approved test recipient numbers. For unrestricted production messaging:

1. **Business verification**: Submit tenant's business documents (NIB / SIUP / NPWP for Indonesian businesses) to Meta. Takes 1-3 weeks.
2. **Display name approval**: The "Display Name" customers see must be approved (avoid trademarks, generic terms, misleading names).
3. **Phone number quality**: Number quality rating is computed daily based on user reports. Stay above "MEDIUM" to keep messaging volume.

This is the only step Meta gates — the tenant must do it themselves (since it's their business identity). We provide guidance but cannot do it on their behalf.

## Costs

Meta WhatsApp pricing is based on **conversation categories** (Marketing / Utility / Authentication / Service). First 1000 conversations per number per month are free; after that:

- **Indonesia rates** (~Rp 350-450 per user-initiated service conversation as of early 2026)
- Marketing template conversations cost more (~Rp 600-900)
- The tenant pays Meta directly — not through us

For most SMEs on our Basic tier, monthly Meta cost is < Rp 100k.

## Common gotchas

| Symptom | Cause |
|---|---|
| "This phone number is on another account" during OTP | The number is still on WhatsApp/WA Business — delete that first |
| Token works for 24h then fails | You used the test token, not a permanent system-user token |
| Webhook verification fails | `WEBHOOK_VERIFY_TOKEN` mismatch between our server and Meta config |
| Bot only replies to 5 specific numbers | Test mode — complete business verification (Step 9) |
| Display name shows as the raw number | Display name approval pending — submit in WhatsApp Manager |
| Quality rating drops to LOW | High user-report rate — review messaging frequency + content; pause if needed |
