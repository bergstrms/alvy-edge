# Alvy Edge för Cloudflare

Alvy Edge rättar brister på er webbplats på vägen till besökaren, utan att sajtens kod ändras. Den körs som en
Worker i ert eget Cloudflare-konto, framför sajten. Läs mer på https://alvy.se/metod.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/bergstrms/alvy-edge)

## Vad Edge gör

- Lägger till säkerhetsheaders som saknas (HSTS, nosniff, skydd mot klickkapning, Referrer- och Permissions-Policy). Befintliga headers skrivs aldrig över.
- Svarar på /.well-known/security.txt och /llms.txt med era uppgifter från Alvy, om sajten inte redan har en llms.txt.
- Låter AI-sökmotorer citera sajten i robots.txt. Era egna spärrar behålls.
- Lägger till strukturerad företagsdata om den saknas.
- Gör de rättningar ni har godkänt i ert Alvy-konto, till exempel alt-texter, kontrast, cookies som väntar på samtycke och policysidor.

Edge hämtar bara era godkända rättningar och företagsuppgifter från Alvy. Ingen besöksdata skickas till Alvy.
Svarar Alvy inte visas sajten som vanligt.

## Installera

1. Klicka på knappen ovan, eller på knappen i ert Alvy-konto under Kom igång → Installera Alvy på er sajt → Cloudflare.
2. Logga in på Cloudflare (eller skapa ett gratis konto). Cloudflare ber er koppla ett GitHub- eller GitLab-konto och lägger en kopia av den här koden där. Alvy får ingen åtkomst till det kontot.
3. Fyll i två värden. Ni hittar båda med kopieringsknappar i Alvy:
   - **ALVY_DOMAIN**: er domän, till exempel exempelbolag.se.
   - **ALVY_CONFIG_URL**: adressen till era rättningar, som börjar med https://alvy.se/api/public?op=edge-config&k=
4. Klicka på Create and deploy (eller Deploy).
5. Testa på Workerns egen adress (den slutar på workers.dev). Där ser ni er sajt med rättningarna. Er riktiga sajt påverkas inte än.
6. När ni är nöjda: i Workern, Settings → Domains & Routes → Add → Route: `er-domän.se/*` och samma med www. Välj Fail open, så visas sajten som vanligt om Workern skulle få fel. Domänen behöver gå via Cloudflare (orange moln).
7. Klicka på Skanna nu i Alvy.

## Uppdateringar

Workern uppdateras inte av sig själv. Koppla Cloudflare i Alvy (Kom igång → Cloudflare → Koppla Cloudflare) med
Workerns namn, så lägger Alvy in nya versioner åt er. Variablerna ovan ligger kvar.

## Ta bort

Ta bort routen så är sajten exakt som innan. Ta sedan bort Workern om ni vill.

---

Version 8. Filen src/index.js genereras från Alvys kod och ska inte ändras för hand.
