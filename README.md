# Myunani WiFi Billing

Mfumo wa WiFi hotspot billing wa **kukodisha** (SaaS) wa Myunani Connect. Wamiliki wa hotspot (wapangaji) wanajisajili, wanaunganisha
vifaa vyao, wanauza vocha au wateja wanalipa kwa simu, na Myunani Connect inapata **asilimia ya mauzo** kila mwezi.

## Unachopata

| Sehemu | Kazi |
| --- | --- |
| **Mpangaji** (`/app`) | Dashibodi, vifaa, vifurushi, vocha (kutengeneza na kuchapisha), malipo ya simu, wauzaji, mipangilio, ada ya Myunani |
| **Admin wa Myunani** (`/admin`) | Kuidhinisha au kusimamisha wapangaji, asilimia ya kila mmoja, ankara za kila mwezi, uchunguzi wa vifaa |
| **Portal ya wateja** (`/p/<code>`) | Ukurasa wa kununua WiFi (M-Pesa, Tigo Pesa, Airtel Money, HaloPesa) au kuweka vocha |
| **RADIUS** (UDP 1812/1813) | Inakubali au kukataa wateja, inaweka muda, kasi na kikomo cha data, na inahesabu matumizi |

### Vifaa vinavyosaidiwa
- **MikroTik** (RouterOS 7): mmiliki anabandika **mstari mmoja** kwenye Terminal. Script inaweka RADIUS, ukurasa wa login, walled garden na jina la kifaa yenyewe.
- **TP-Link Omada** (Controller, OC200/OC300, Omada Cloud): hatua 5 zenye thamani za kunakili (RADIUS, NAS ID, Portal URL).
- **Ruijie / Reyee** (Ruijie Cloud au gateway ya EG): hatua 5 zenye thamani za kunakili.

Ukurasa wa kifaa unaonyesha hali yake moja kwa moja: ✓ script imewekwa, ✓ kifaa kimeongea na seva, ✓ mteja wa kwanza amefungua portal.

### Pesa
- Pesa za wateja zinaingia **moja kwa moja kwenye akaunti ya mpangaji** (AzamPay au Selcom yake). Myunani haishiki pesa zao.
- Kila mpangaji ana **aina yake ya ada**, ambayo admin anachagua:
  - **Asilimia ya mauzo:** `asilimia × thamani ya vocha zilizoanza kutumika mwezi huo` (saa za Afrika Mashariki);
  - **Kiasi maalum (fixed):** kiasi kile kile kila mwezi ambao mpangaji alikuwa ameidhinishwa.
- Ankara zinatengenezwa zenyewe mwanzoni mwa kila mwezi. Admin anaweka alama "Imelipwa" au "Samehe".
- Mpangaji anayesimamishwa: wateja wake wanakataliwa kuunganishwa mpaka arudishwe.

### Usalama
- Kila kifaa kina siri yake ya RADIUS. Siri hizo na funguo za malipo zimefungwa kwa AES-256-GCM (`SEAL_KEY`).
- RADIUS inakagua Message-Authenticator (kinga ya Blast-RADIUS) na inauweka kwenye kila jibu.
- Kila swali la mpangaji lina `tenant_id` yake, hivyo hakuna anayeona data za mwingine. Wauzaji (staff) wanaona vocha tu.
- Watumiaji wote wanaingia kwa **barua pepe** na nenosiri. Kila mmoja anaweza kubadilisha nenosiri lake ("Akaunti yangu"); admin anaweza kumwekea mpangaji nenosiri la muda akisahau.
- CSRF kwenye fomu zote, vikao vya PostgreSQL, na kikomo cha majaribio ya kuingia.

## Kusimika kwenye VPS (mara moja)

1. **Nunua VPS** ya Ubuntu 24.04 (1 GB RAM inatosha mwanzoni), mf. Contabo, Hetzner au DigitalOcean.
2. **DNS:** ongeza rekodi `A` ya `billing` inayoelekeza kwenye IP ya VPS (kwa domain `myunaniconnect.or.tz`).
3. **Simika:**
   ```bash
   apt-get update && apt-get install -y git
   git clone https://github.com/Myunani/Myunaniconnect-Wifi-Billing-System.git /root/billing-setup
   DOMAIN=billing.myunaniconnect.or.tz EMAIL=barua@yako bash /root/billing-setup/deploy/setup.sh
   ```
   Mwishoni script inaonyesha nenosiri la admin **mara moja tu**: liandike mahali salama.
4. Fungua `https://billing.myunaniconnect.or.tz`, ingia kama admin, na wapangaji wajisajili kupitia `/signup`.

Kusasisha baadaye: `sudo bash /opt/myunani-billing/deploy/update.sh`. Backup ya database inafanyika kila usiku (`/var/backups/myunani-billing`).

> **Muhimu:** `SEAL_KEY` iliyo kwenye `/etc/myunani-billing.env` usiipoteze wala usiibadilishe. Bila hiyo siri za vifaa na funguo za malipo hazifunguki.
> Weka nakala yake mahali salama nje ya seva.

## Majaribio kwenye kompyuta

```bash
npm install
cp .env.example .env    # jaza DATABASE_URL, SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm start
npm test                # RADIUS: PAP, CHAP, MAC, data, kusimamishwa (inahitaji DB ya majaribio, angalia test/radius.test.js)
```

Kwenye majaribio (si production) kuna mtoa malipo "Majaribio", ambaye anakubali malipo yenyewe baada ya sekunde 3.

## Omada na Ruijie: ukaguzi wa kwanza

MikroTik imejaribiwa kikamilifu. Kwa Omada na Ruijie, majina ya vigezo vya portal yanatofautiana kati ya matoleo ya firmware.
Kifaa cha kwanza cha kila aina kikiunganishwa, admin aangalie **Admin → mpangaji → Vifaa na uchunguzi**: pale kuna vigezo halisi
ambavyo kifaa kilituma, na fomu ya kubadilisha Login URL au majina ya sehemu bila kubadilisha msimbo.
