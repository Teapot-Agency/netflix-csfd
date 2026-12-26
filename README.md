# Netflix a HBO Max + ČSFD

Neoficiálny prototyp Chrome rozšírenia (Manifest V3), ktoré na dlaždiciach Netflixu a HBO Max ukazuje hodnotenie z [ČSFD](https://www.csfd.cz). Nie je prepojené s Netflixom, HBO Max ani s ČSFD.

[Inštalácia v slovenčine](#inštalácia-v-chrome-sk) · [Installation in English](#install-in-chrome-en)

## Inštalácia v Chrome (SK)

1. V tomto repozitári na GitHube klikni na **Code → Download ZIP** a stiahnutý ZIP rozbaľ.
2. V Chrome otvor novú kartu, zadaj `chrome://extensions` a zapni **Režim pre vývojárov** (**Developer mode**).
3. Klikni na **Načítať rozbalené** (**Load unpacked**) a vyber rozbalený priečinok, v ktorom je priamo súbor `manifest.json`.
4. V rovnakom profile Chrome otvor [csfd.cz](https://www.csfd.cz/) a ak sa zobrazí overenie prehliadača, nechaj ho dokončiť.
5. Otvor alebo obnov [Netflix](https://www.netflix.com/) alebo [HBO Max](https://www.hbomax.com/). Hodnotenia ČSFD sa zobrazia na dlaždiciach filmov a seriálov.

Na inštaláciu stačí Chrome a rozbalený priečinok. Priečinok si ponechaj, Chrome z neho načítava rozšírenie.

## Install in Chrome (EN)

1. In this GitHub repository, click **Code → Download ZIP**, then extract the downloaded ZIP.
2. In Chrome, open a new tab, enter `chrome://extensions`, and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder that directly contains `manifest.json`.
4. Open [csfd.cz](https://www.csfd.cz/) in the same Chrome profile. If a browser verification screen appears, let the check finish.
5. Open or refresh [Netflix](https://www.netflix.com/) or [HBO Max](https://www.hbomax.com/). ČSFD ratings will appear on movie and series tiles.

You only need Chrome and the extracted folder. Keep the folder in place because Chrome loads the extension from it.

## Ako to funguje

- `src/content.js` nájde dlaždice (`a[data-uia="standard-card"]` a `progress-card` v novom Netflixe, `.title-card-container` v starom) a z `aria-label` zoberie názov. Pri otvorení stránky si načíta celú cache zo `chrome.storage.local` do pamäte, takže uložené hodnotenia ukáže hneď. Nové hodnotenia dostáva cez `storage.onChanged`, aj keď ich stiahla iná karta.
- V riadkoch sa hodnotenia ťahajú pre dlaždice na obrazovke. Na stránkach s mriežkou (vyhľadávanie, Môj zoznam) pre všetky dlaždice, lebo zoradenie potrebuje všetky. Tie na obrazovke idú prvé.
- `src/background.js` vyhľadá názov na ČSFD (`/hledat/?q=`, pri názve s dvojbodkou skúsi aj časť za ňou a pred ňou). Z výsledkov vynechá epizódy a série a najprv skúsi tie, ktoré majú hodnotenie (filmy aj seriály spolu). Vezme prvý, medzi ktorého názvami (český, originálny, SK, EN…) je názov z Netflixu, inak prvý kandidát so značkou `~`. Zo stránky filmu (JSON-LD) prečíta percentá a počet hodnotení.
- Naraz idú najviac 4 requesty, každý ďalší najskôr 150 ms po predchádzajúcom, s timeoutom 12 s. Poradie: stránky filmov, potom dlaždice na obrazovke, potom zvyšok. Pri HTTP 429 fronta na 10 s zastaví.
- Cache: hodnotenie je čerstvé 14 dní (nenájdený titul 3 dni). Staršie sa ukáže hneď a obnoví sa na pozadí, po 180 dňoch sa zmaže. Keď sa zmení logika priraďovania (`ncsfdMatchVersion` v `src/normalize.js`), staré záznamy sa týmto spôsobom prepočítajú.
- `src/csfd-parse.js` obsahuje čisté parsery bez DOM, testované v Node.

### Lišta na stránke vyhľadávania

Nad mriežkou výsledkov (prilepená pod hlavičkou Netflixu):

- **Poradie Netflixu / Podľa hodnotenia** – zoradenie cez CSS `order`, takže uzly Netflixu sa v DOM nepresúvajú.
- **Skryť pod 60 % / 65 % / 70 % / vypnuté** – predvolene 60 %. Skryje filmy s priemerom pod hranicou aj filmy, ktoré ČSFD ešte priemer nedalo (`ČSFD ?`). Nenájdené (`ČSFD –`) a ešte nenačítané ostávajú viditeľné.

### Hlavná stránka a riadky (Home, Filmy, Seriály)

- Vpravo hore pod lištou Netflixu je panel ČSFD s tým istým prepínačom **Skryť pod**. Nastavenie je spoločné pre všetky stránky.
- Dlaždice pod hranicou z riadkov zmiznú a riadok sa posunie bez medzier. Poradie riadkov ostáva podľa Netflixu, pretože riadky sa točia dokola.
- „Pokračovať v pozeraní“ sa neskrýva nikdy.
- **Rebríček** otvorí zoznam všetkých titulov, ktoré sa na stránke doteraz načítali, zoradený podľa hodnotenia. Klik otvorí detail na Netflixe.
- **Stav** – koľko dlaždíc má hodnotenie, koľko sa načítava a koľko je skrytých.

Pri zoradení idú hore filmy s hodnotením, pod nimi tie, ktoré sa ešte načítavajú (po načítaní sa presunú na svoje miesto), a na konci filmy bez priemeru alebo nenájdené. Keď zoscrolluješ na koniec, Netflix pridá ďalšie výsledky a tie sa zaradia rovnako. Nastavenie sa pamätá.

### HBO Max

Funguje rovnako ako na Netflixe (odznaky, skrývanie, rebríček, zoradenie vo vyhľadávaní), s týmito rozdielmi:

- Odkaz dlaždice prezradí, či ide o film alebo seriál, takže sa rovnomenný film a seriál nepomiešajú (napr. Harry Potter).
- Vo vyhľadávaní HBO Max uvádza rok filmu, takže sa vyberie verzia z toho roku. Rok si rozšírenie zapamätá a použije ho aj v riadkoch, kde ho HBO Max neuvádza. Kým ho nepozná, porovná počet hlasov na ČSFD; keď nie je jasný víťaz, odznak má `~`.
- Keď sa na ČSFD nenájde nič podobné (napr. krb či podcast k seriálu), ukáže sa `ČSFD –`, nie hodnotenie iného titulu.
- Pri zoradení podľa hodnotenia sú šport a videá na konci.
- Šport, kanály, jednotlivé videá a „Continue Watching“ odznak nemajú a nikdy sa neskrývajú.

### Odznaky

| Odznak | Význam |
|---|---|
| `78 %` červený / modrý / sivý | hodnotenie a farba ako na ČSFD |
| `~63 %` šikmo | názov na Netflixe sa nezhoduje so žiadnym názvom filmu na ČSFD, film môže byť iný |
| `ČSFD ?` | film na ČSFD je, ale má málo hodnotení a ČSFD priemer neukazuje |
| `ČSFD –` | na ČSFD sa nenašiel |
| `ČSFD ↻` | ČSFD chce overiť prehliadač; klikni, nechaj csfd.cz dokončiť overenie a obnov Netflix |
| `ČSFD ×` | chyba pri načítaní |

Klik na odznak otvorí film na ČSFD.

## Ochrana ČSFD proti botom

ČSFD stojí za Anubis (proof-of-work). Rozšírenie overenie **nerieši samo**. Spolieha sa na cookie, ktorú Chrome dostane pri tvojej bežnej návšteve csfd.cz. Keď narazí na overenie, na 30 s prestane posielať requesty a ukáže `ČSFD ↻`.

## Známe obmedzenia

- Dlaždica na Netflixe nemá rok, takže pri rovnakých názvoch môže vybrať zlý film (preto `~`).
- Hodnotenie sa zatiaľ neukazuje v náhľade po prejdení myšou ani v detaile filmu.
- Prvé načítanie veľkej mriežky trvá (zhruba 2–3 tituly za sekundu); ďalšie návštevy idú z cache.
- Selektory Netflixu a HBO Max sa môžu kedykoľvek zmeniť.

## Testy

```bash
npm test
```

Fixtures `tests/fixtures/search.mjs` a `movie1.mjs` pochádzajú z [node-csfd-api](https://github.com/bartholomej/node-csfd-api) (MIT).
