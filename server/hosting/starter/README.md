# Your portfolio

1. Put your website in `site/`.
2. In your Cloudflare account, open Networking > Tunnels, create a tunnel and copy only its token.
3. Put the token in `.env` after `TUNNEL_TOKEN=`. Never commit this file or share the token.
4. Start: `docker compose up -d --build`
5. Check: `docker compose logs tunnel` should say "Registered tunnel connection".
6. In the tunnel's Routes tab, add a published application with your hostname and the service URL `http://web:80`.

After a change, run step 4 again, then `docker image prune -f` to delete old images.
Your Docker space is limited: `docker system df` shows what you use.
