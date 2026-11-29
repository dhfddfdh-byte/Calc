# Configure Roblox sign-in

1. Register a confidential OAuth app in the Roblox Creator Dashboard with the `openid` and `profile` permissions. Use the callback URL displayed by Supabase when setting up the provider.
2. In the Calc Supabase project, open Authentication and select Auth Providers. Add a custom OpenID Connect provider with ID `custom:roblox` and issuer `https://apis.roblox.com/oauth`. Enter the Roblox app ID and secret in Supabase.
3. Add `https://dhfddfdh-byte.github.io/Calc/account.html` to the Supabase redirect URL allowlist.
4. Set `robloxProvider: 'custom:roblox'` in `src/v2/config.mjs` and publish. Test a Roblox login and an authenticated save and restore using a test account.

Calc requests identity and public profile. It uses a PKCE authorization code and holds the Calc token in the account page. Roblox sign-in is a separate Calc login until account linking is configured. Existing email backups belong to the original email account.
