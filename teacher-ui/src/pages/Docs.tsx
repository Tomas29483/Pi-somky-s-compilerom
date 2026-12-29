// "Documentation" tab: how to use the system, with example programs, inputs and outputs.
// Long prose lives here in both languages instead of in the i18n JSON files.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TestSquare } from '../components/TestSquare.tsx';

interface Section { id: string; title: string; body: ReactNode }

/** Example: program, input, expected output. */
function Example({ code, input, output, labels }: { code: string; input?: string; output: string; labels: [string, string, string] }) {
  return (
    <div className="doc-example">
      <div><div className="doc-label">{labels[0]}</div><pre className="code">{code}</pre></div>
      <div className="doc-io">
        {input !== undefined && <div><div className="doc-label">{labels[1]}</div><pre className="code">{input}</pre></div>}
        <div><div className="doc-label">{labels[2]}</div><pre className="code">{output}</pre></div>
      </div>
    </div>
  );
}

const PY = `n = int(input())
cisla = list(map(int, input().split()))
print(sum(cisla))`;
const PHP_PLAIN = `$n = (int) trim(fgets(STDIN));
$cisla = array_map('intval', explode(' ', trim(fgets(STDIN))));
echo array_sum($cisla), "\\n";`;
const PHP_HTML = `<ul>
<?php foreach (['a', 'b'] as $x): ?>
  <li><?= $x ?></li>
<?php endforeach; ?>
</ul>`;
const PHP_HTML_OUT = `<ul>
  <li>a</li>
  <li>b</li>
</ul>`;
const CS = `int n = int.Parse(Console.ReadLine()!);
var cisla = Console.ReadLine()!
    .Split(' ', StringSplitOptions.RemoveEmptyEntries)
    .Select(int.Parse);
Console.WriteLine(cisla.Sum());`;
const SQL_TEMPLATE = `CREATE TABLE ziaci (
  id INT PRIMARY KEY,
  meno VARCHAR(50) NOT NULL,
  trieda VARCHAR(5) NOT NULL
);
INSERT INTO ziaci VALUES
  (1, 'Eva', '3.A'), (2, 'Adam', '3.B'), (3, 'Boris', '3.A');`;
const SQL_REF = `SELECT meno FROM ziaci WHERE trieda = '3.A' ORDER BY meno;`;
const SQL_OUT = `meno
-----
Boris
Eva`;
const SQL_UPDATE = `UPDATE ziaci SET trieda = '4.A' WHERE trieda = '3.A';`;
const SQL_CHECK = `SELECT id, trieda FROM ziaci ORDER BY id;`;
const JSON_EXAMPLE = `{
  "title": "Cykly – 3.A",
  "editorTier": "highlight",
  "showTestsPanel": true,
  "submitCooldownS": 45,
  "tasks": [
    {
      "kind": "code", "title": "Súčet", "points": 5, "language": "python",
      "body": "Na prvom riadku je n, na druhom n čísel. Vypíš ich súčet.",
      "starterCode": null, "referenceSolution": "n = int(input())\\nprint(sum(map(int, input().split())))",
      "inputBounds": [{ "name": "n", "type": "int", "min": 1, "max": 100 },
                      { "name": "cisla", "type": "list", "min": -1000, "max": 1000, "count": "n" }],
      "timeLimitMs": 1000, "memoryLimitKb": 65536, "sqlTemplate": null, "choices": null, "correct": null,
      "tests": [
        { "hidden": false, "hint": null, "input": "3\\n1 2 3\\n", "expectedOutput": "6\\n", "compareMode": "trim",
          "setupSql": null, "referenceSql": null, "checkSql": null, "ordered": false }
      ]
    },
    { "kind": "choice", "title": "Typy", "body": "Ktoré typy sú celočíselné?", "points": 1,
      "choices": ["int", "float", "long"], "correct": [0, 2], "tests": [] },
    { "kind": "fill", "title": "Kľúčové slovo", "body": "Ktorým slovom sa v Pythone definuje funkcia?", "points": 1,
      "correct": ["def"], "tests": [] }
  ]
}`;

function sk(): Section[] {
  const L: [string, string, string] = ['Program', 'Vstup', 'Výstup'];
  return [
    {
      id: 'overview', title: 'Ako to funguje',
      body: <>
        <p>Žiaci píšu písomku v aplikácii <strong>Písomky</strong> na Windows notebookoch pripojených na Wi-Fi písomky. Kód sa spúšťa na serveri (Raspberry Pi) v izolovanom sandboxe, takže na notebookoch nemusí byť nainštalovaný žiadny kompilátor.</p>
        <p>Toto rozhranie pre učiteľa funguje z bežnej siete s internetom (Wi-Fi, na ktorej je server), napr. <code>https://192.168.100.53</code>, aj z Wi-Fi písomky na adrese <code>https://192.168.10.10:8443</code>. Na prihlasovaciu stránku sa tak dostanú aj žiaci, preto používajte silné heslo. Písomky sa dajú pripravovať aj vtedy, keď je router písomky vypnutý.</p>
        <ol>
          <li><strong>Triedy</strong> – vytvor triedu a pridaj žiakov (ručne alebo importom z EduPage). Triedy sú spoločné pre všetkých učiteľov. Heslá sa zobrazia iba raz, vytlač si ich.</li>
          <li><strong>Písomky → Nová písomka</strong> – zadaj úlohy, testy a vzorové riešenia.</li>
          <li><strong>Otvoriť</strong> – žiaci sa prihlásia a písomka sa im hneď zobrazí. Otvorená písomka sa už nedá upravovať (dá sa skopírovať).</li>
          <li><strong>Priebeh</strong> – vidíš, kto je pripojený, ako mu idú úlohy a podozrivé udalosti.</li>
          <li><strong>Ukončiť</strong> – posledný kód každého žiaka sa ohodnotí na všetkých testoch vrátane skrytých.</li>
          <li><strong>Výsledky</strong> – body za úlohy, export do CSV. <strong>Záznam</strong> ukáže, ako žiak písal.</li>
        </ol>
      </>,
    },
    {
      id: 'tasks', title: 'Typy úloh',
      body: <>
        <ul>
          <li><strong>Programovacia</strong> (Python, PHP, C#, SQL) – žiak píše kód, môže ho spustiť s vlastným vstupom („Spustiť“) a odovzdať na testy („Odovzdať“). Medzi odovzdaniami je pauza (nastavíš ju v písomke).</li>
          <li><strong>Výber z možností</strong> – zaškrtni správne možnosti; žiak musí trafiť presne všetky správne.</li>
          <li><strong>Doplňovačka</strong> – zoznam akceptovaných odpovedí, každá na riadok. Veľkosť písmen a medzery navyše sa ignorujú.</li>
        </ul>
        <p>Body za programovaciu úlohu = body × (počet prejdených testov / počet všetkých testov) zo záverečného hodnotenia.</p>
      </>,
    },
    {
      id: 'tests', title: 'Testy',
      body: <>
        <p>Program dostane <strong>vstup testu na štandardný vstup</strong> a jeho štandardný výstup sa porovná s očakávaným výstupom. Chybový výstup (stderr) sa neporovnáva.</p>
        <ul>
          <li>Testy úlohy sú v editore v dvoch častiach. <strong>Zobrazené testy</strong> sa spúšťajú pri každom odovzdaní počas písomky. Vstupy a výstupy žiak nikdy nevidí, iba výsledok (a jednotlivé testy, ak zapneš „Žiaci vidia panel testov“).</li>
          <li><strong>Skryté testy</strong> sa spustia iba pri záverečnom hodnotení (po ukončení písomky alebo keď ju žiak sám ukončí). Test presunieš do druhej časti tlačidlom pri ňom.</li>
          <li><strong>Nápoveda</strong> sa žiakovi ukáže, keď daný test neprejde.</li>
        </ul>
        <h3>Porovnanie výstupu</h3>
        <div className="table-wrap"><table className="compact">
          <thead><tr><th>Režim</th><th>Čo sa ignoruje</th><th>Očakávané <code>1 2\n3</code> – prejde aj</th></tr></thead>
          <tbody>
            <tr><td>Ignorovať medzery na konci riadkov (odporúčané)</td><td>medzery/tabulátory na konci riadkov, CRLF vs. LF, prázdne riadky na konci</td><td><code>1 2␠␠\n3\n\n</code></td></tr>
            <tr><td>Iba slová/čísla</td><td>všetky medzery a zalomenia riadkov</td><td><code>1\n2 3</code></td></tr>
            <tr><td>Presne</td><td>nič</td><td>iba <code>1 2\n3</code></td></tr>
          </tbody>
        </table></div>
        <h3>Ako testy vidí žiak</h3>
        <div className="doc-squares">
          <span><TestSquare n={1} verdict="OK" /> správne</span>
          <span><TestSquare n={2} verdict="WA" /> nesprávny výstup</span>
          <span><TestSquare n={3} verdict="RE" /> chyba počas behu</span>
          <span><TestSquare n={4} verdict="TLE" /> prekročený časový limit</span>
          <span><TestSquare n={5} verdict="MLE" /> prekročený pamäťový limit</span>
          <span><TestSquare n={6} verdict="SKIP" /> nespustený (napr. chyba kompilácie)</span>
          <span><TestSquare n={7} verdict={null} /> ešte neodovzdané</span>
        </div>
        <p>Pod štvorčekmi je celkový výsledok, napr. „Nesprávny výstup (66,67 %)“ – percento prejdených testov.</p>
        <h3>Upozornenie na rovnaké testy</h3>
        <p>Ak majú dva testy tej istej úlohy rovnaký vstup, editor ich označí ⚠ – testujú to isté. Ak majú rovnaký vstup, ale iný očakávaný výstup, testy si odporujú a jeden z nich nikdy nemôže prejsť.</p>
      </>,
    },
    {
      id: 'reference', title: 'Vzorové riešenie a limity',
      body: <>
        <p>Pri programovacej úlohe (okrem SQL) môžeš napísať <strong>vzorové riešenie</strong>. Tlačidlo „Vygenerovať očakávané výstupy a zmerať“ ho spustí na vstupoch všetkých testov na serveri, v tom istom sandboxe ako kód žiakov:</p>
        <ul>
          <li>výstupy sa doplnia ako očakávané výstupy testov (pri testoch, kde riešenie spadlo alebo prekročilo limit, sa nič nezmení),</li>
          <li>pri každom teste vidíš <strong>čas</strong> (procesorový) a <strong>pamäť</strong>, ktoré riešenie potrebovalo,</li>
          <li>navrhnú sa limity s rezervou (3× čas, aspoň +1 s; 2× pamäť, aspoň +32 MB), ktoré jedným klikom použiješ.</li>
        </ul>
        <p>„Pridať viac testov naraz“: vlož vstupy oddelené riadkom <code>---</code> a testy sa vytvoria aj s výstupmi:</p>
        <pre className="code">{'3\n1 2 3\n---\n1\n42\n---\n5\n-1 -2 -3 -4 -5'}</pre>
        <h3>Rozsah vstupu a náhodné testy</h3>
        <p>Pod zadaním programovacej úlohy nastav <strong>rozsah vstupu</strong>: každý riadok tabuľky je jeden riadok vstupu programu, v tomto poradí. Typy: celé číslo, desatinné číslo, zoznam celých čísel (na jednom riadku, oddelené medzerou; počet je pevné číslo alebo názov celého čísla vyššie) a text z malých písmen (pri texte je „Od – Do“ jeho dĺžka).</p>
        <div className="table-wrap"><table className="compact">
          <thead><tr><th>Názov</th><th>Typ</th><th>Od</th><th>Do</th><th>Počet</th></tr></thead>
          <tbody>
            <tr><td>n</td><td>celé číslo</td><td>1</td><td>100</td><td /></tr>
            <tr><td>cisla</td><td>zoznam celých čísel</td><td>-1000</td><td>1000</td><td>n</td></tr>
          </tbody>
        </table></div>
        <p>Žiaci rozsah vidia hneď pod zadaním:</p>
        <ol><li>n – celé číslo, 1 ≤ n ≤ 100</li><li>cisla – n celých čísel oddelených medzerou, každé od −1000 do 1000</li></ol>
        <p>Pri vzorovom riešení potom „Náhodné testy z rozsahu vstupu“ vytvorí zvolený počet testov (predvolene skrytých) a hneď k nim vypočíta výstupy. Prvý test má všetko na minime, druhý na maxime (dobrý test času a pamäte), ostatné sú náhodné, napr.:</p>
        <div className="doc-example">
          <div><div className="doc-label">Test 1 (minimá)</div><pre className="code">{'1\n-1000'}</pre></div>
          <div><div className="doc-label">Test 3 (náhodný)</div><pre className="code">{'4\n17 -803 512 96'}</pre></div>
        </div>
        <p>Predvolené limity (ak pole necháš prázdne): Python a PHP 2 s a 256 MB, C# 3 s a 384 MB. .NET potrebuje už na štart približne 30–60 MB pamäte, preto pri C# nedávaj limit pod 64 MB.</p>
      </>,
    },
    {
      id: 'python', title: 'Python',
      body: <>
        <p>Python 3. Vstup čítaj cez <code>input()</code> alebo <code>sys.stdin</code>, výstup cez <code>print()</code>.</p>
        <Example code={PY} input={'3\n1 2 3'} output={'6'} labels={L} />
      </>,
    },
    {
      id: 'php', title: 'PHP',
      body: <>
        <p>PHP sa spúšťa z príkazového riadku (nie cez webový server). Platí jednoduché pravidlo:</p>
        <ul>
          <li><strong>Kód bez značky <code>&lt;?php</code></strong> sa spustí celý ako PHP. Značku netreba písať – žiaci píšu iba príkazy.</li>
          <li><strong>Kód so značkou <code>&lt;?php</code> alebo <code>&lt;?=</code></strong> je bežný PHP súbor: text mimo značiek (napr. HTML) sa vypíše tak, ako je. Takto sa dajú testovať aj úlohy, ktoré generujú HTML.</li>
        </ul>
        <p>Vstup čítaj cez <code>fgets(STDIN)</code> alebo <code>stream_get_contents(STDIN)</code>, výstup cez <code>echo</code>. Chyby a varovania idú na chybový výstup, takže nepokazia porovnanie výstupu.</p>
        <Example code={PHP_PLAIN} input={'3\n1 2 3'} output={'6'} labels={L} />
        <Example code={PHP_HTML} output={PHP_HTML_OUT} labels={L} />
      </>,
    },
    {
      id: 'csharp', title: 'C#',
      body: <>
        <p>Aktuálny C# (.NET). Stačí kód na najvyššej úrovni (bez <code>class Program</code> a <code>Main</code>), ale funguje aj klasická trieda s metódou <code>Main</code>. Automaticky sú dostupné <code>System</code>, <code>System.Collections.Generic</code>, <code>System.IO</code>, <code>System.Linq</code>, <code>System.Text</code> a <code>System.Threading.Tasks</code>.</p>
        <Example code={CS} input={'3\n1 2 3'} output={'6'} labels={L} />
      </>,
    },
    {
      id: 'sql', title: 'SQL (MySQL)',
      body: <>
        <p>Každé spustenie dostane vlastnú dočasnú databázu vytvorenú z <strong>databázy úlohy</strong> (CREATE TABLE + INSERT). Výsledok dopytu žiaka sa porovná s výsledkom tvojho <strong>vzorového riešenia</strong> v teste (stĺpce aj riadky). Ak na poradí riadkov záleží (ORDER BY v zadaní), zaškrtni „Na poradí riadkov záleží“.</p>
        <div className="doc-example">
          <div><div className="doc-label">Databáza úlohy</div><pre className="code">{SQL_TEMPLATE}</pre></div>
          <div className="doc-io">
            <div><div className="doc-label">Vzorové riešenie</div><pre className="code">{SQL_REF}</pre></div>
            <div><div className="doc-label">Výsledok</div><pre className="code">{SQL_OUT}</pre></div>
          </div>
        </div>
        <p>Pri úlohách typu INSERT/UPDATE/DELETE zadaj <strong>kontrolný dopyt</strong>: spustí sa po riešení žiaka aj po tvojom a porovnajú sa jeho výsledky. Napr. pre úlohu „presuň triedu 3.A do 4.A“:</p>
        <div className="doc-example">
          <div><div className="doc-label">Vzorové riešenie</div><pre className="code">{SQL_UPDATE}</pre></div>
          <div className="doc-io"><div><div className="doc-label">Kontrolný dopyt</div><pre className="code">{SQL_CHECK}</pre></div></div>
        </div>
        <p>„Dáta navyše pre tento test“ sa vložia pred riešením – takto otestuješ ten istý dopyt na inom obsahu tabuliek.</p>
      </>,
    },
    {
      id: 'live', title: 'Počas písomky',
      body: <>
        <ul>
          <li>V tabuľke priebehu je pri každej úlohe najlepší počet prejdených testov; ✓ pri odpovedi, … ak žiak zatiaľ iba spúšťal.</li>
          <li><strong>Upozornenia</strong> (prilepenie zvonka, pokus o Alt+Tab, okno mimo popredia, iný program na ploche, …) sú iba upozornenia na to, čo stojí za pozretie v zázname – nie dôkaz podvádzania. Vpravo sú zoradené podľa kategórií (vkladanie, skratky, opustenie okna, zdieľanie obrazovky, lokálna AI, …); každú kategóriu rozbalíš kliknutím, číslo udáva počet upozornení. Kliknutím na počet pri žiakovi uvidíš len jeho.</li>
          <li>Ak sa žiak potrebuje prihlásiť na inom notebooku, stačí sa prihlásiť; staré prihlásenie sa ukončí (a zaznamená sa).</li>
        </ul>
      </>,
    },
    {
      id: 'student', title: 'Aplikácia žiaka',
      body: <>
        <ul>
          <li>Aplikácia beží na vlastnej ploche cez celú obrazovku. Klávesové skratky na prepínanie okien (Win, Alt+Tab, …) sú zablokované a zaznamenané.</li>
          <li>Hore je zadanie, vpravo hore šípky medzi úlohami (← 2/5 →). Pod editorom sú testy, vpravo konzola s tlačidlami Spustiť a Odovzdať.</li>
          <li><strong>Konzola je terminál</strong>: „Spustiť“ spustí program na serveri a jeho výstup sa zobrazuje priebežne. Keď program čaká na vstup (<code>input()</code>, <code>Console.ReadLine()</code>, <code>fgets(STDIN)</code>), žiak ho napíše do posledného riadku a stlačí Enter. Ctrl+D ukončí vstup, Ctrl+C alebo „Zastaviť“ program zastaví. Program môže na vstup čakať najviac 5 minút. Čo žiak do programu napísal, uvidíš v zázname pri danom spustení. Pri SQL úlohách konzola ukazuje tabuľky výsledku ako doteraz.</li>
          <li><strong>Ukončiť písomku</strong>: žiak môže písomku kedykoľvek ukončiť. Po upozornení sa ohodnotí kód, ktorý má práve v editoroch, aplikácia sa zavrie a znova sa prihlásiť nemôže. Ak to urobil omylom, v priebehu písomky klikni pri jeho mene na „Povoliť znova“.</li>
          <li><strong>Iba cez aplikáciu</strong>: server písomku nedá nikomu bez spojenia aplikácie (prehliadač, vlastný skript ani program ju nedostanú) a kód prijme iba taký, aký aplikácia zaznamenala pri písaní. Ak sa niekto pokúsi použiť server bez aplikácie, alebo odovzdá kód, ktorý v aplikácii nenapísal, zobrazí sa to ako udalosť.</li>
          <li><strong>Aktualizácie</strong>: novú verziu aplikácie stačí nahrať na server. Aplikácia si ju pri spustení stiahne a nainštaluje sama, ešte na prihlasovacej obrazovke (nikdy nie počas písomky). Verzia je napísaná pod tlačidlom Prihlásiť sa. Aplikácia prijme len verziu podpísanú kľúčom vývojára, nie hocijaký program zo siete.</li>
        </ul>
      </>,
    },
    {
      id: 'replay', title: 'Záznam písania',
      body: <>
        <p>Záznam prehrá celú písomku žiaka na jednej časovej osi. Pás nad grafom ukazuje, ktorú úlohu mal žiak práve otvorenú (farba a číslo úlohy), čiary dĺžku kódu každej úlohy. Ďalej sú vyznačené prilepenia, čas mimo okna, spustenia/odovzdania a udalosti.</p>
        <p>Časový úsek grafu je predvolene celá písomka daného žiaka (od prvej po poslednú aktivitu). Zmeníš ho poľami „od/do“, tlačidlom „Celá písomka“ alebo ťahaním myšou cez graf. Kliknutie do grafu skočí v zázname na daný čas.</p>
        <p>Záznam sa stiahne celý naraz pri otvorení žiaka a prehráva sa v prehliadači; počas prebiehajúcej písomky sa doťahuje len to, čo pribudlo. Rýchlosť ide až po 1024×, a „Preskakovať pauzy“ (zapnuté) preskočí čas, keď žiak nepísal.</p>
      </>,
    },
    {
      id: 'library', title: 'Knižnica otázok',
      body: <>
        <p><strong>Knižnica otázok</strong> je spoločná pre všetkých učiteľov. V editore písomky tlačidlom <strong>Pridať z knižnice</strong> vyberieš otázky (dajú sa filtrovať podľa typu, jazyka a témy) a pridajú sa do písomky ako kópia, ktorú môžeš upraviť. Tlačidlom <strong>Uložiť do knižnice</strong> pri úlohe ju sprístupníš ostatným.</p>
        <p>Otázky sa dajú importovať zo súboru JSON (stránka Knižnica otázok). Súbory v priečinku <code>question-library/</code> v repozitári sa načítajú pri každom štarte servera; ich formát a pravidlá pre generovanie otázok (aj pomocou AI) sú v <code>question-library/AGENTS.md</code>.</p>
      </>,
    },
    {
      id: 'edupage', title: 'Import žiakov z EduPage',
      body: <>
        <p>V časti <strong>Triedy → Import z EduPage</strong> zadaj adresu školy (napr. <code>mojaskola</code> pre mojaskola.edupage.org), svoje meno a heslo na EduPage a klikni na „Načítať triedy“. Vyber triedy a importuj ich: vytvoria sa so všetkými žiakmi a dostaneš prihlasovacie lístky na vytlačenie.</p>
        <p>Heslo na EduPage sa použije iba na toto jedno prihlásenie a server ho neukladá. Server musí byť pripojený na internet. Ak trieda s rovnakým názvom už existuje, pridajú sa do nej len chýbajúci žiaci. Účty s dvojstupňovým overením import nepodporuje.</p>
      </>,
    },
    {
      id: 'json', title: 'Import a export (JSON)',
      body: <>
        <p>Písomku si môžeš uložiť ako JSON a neskôr ju importovať (napr. na budúci rok). Formát:</p>
        <pre className="code">{JSON_EXAMPLE}</pre>
      </>,
    },
  ];
}

function en(): Section[] {
  const L: [string, string, string] = ['Program', 'Input', 'Output'];
  return [
    {
      id: 'overview', title: 'How it works',
      body: <>
        <p>Students take the exam in the <strong>Písomky</strong> app on Windows laptops connected to the exam Wi-Fi. Code runs on the server (Raspberry Pi) in an isolated sandbox, so the laptops need no compilers.</p>
        <p>This teacher interface works from the ordinary network with internet (the Wi-Fi the server is on), e.g. <code>https://192.168.100.53</code>, and from the exam Wi-Fi at <code>https://192.168.10.10:8443</code>. Students can therefore reach the login page too, so use a strong password. Exams can be prepared even while the exam router is off.</p>
        <ol>
          <li><strong>Classes</strong> – create a class and add students (by hand or imported from EduPage). Classes are shared by all teachers. Passwords are shown once; print them.</li>
          <li><strong>Exams → New exam</strong> – enter the tasks, tests and reference solutions.</li>
          <li><strong>Open</strong> – students log in and see the exam right away. An open exam cannot be edited (it can be copied).</li>
          <li><strong>Live view</strong> – who is connected, how they are doing and suspicious events.</li>
          <li><strong>End</strong> – every student's latest code is graded on all tests, hidden ones included.</li>
          <li><strong>Results</strong> – points per task, CSV export. <strong>Replay</strong> shows how a student wrote.</li>
        </ol>
      </>,
    },
    {
      id: 'tasks', title: 'Task types',
      body: <>
        <ul>
          <li><strong>Coding</strong> (Python, PHP, C#, SQL) – the student writes code, runs it on their own input ("Run") and submits it to the tests ("Submit"). There is a pause between submissions (set per exam).</li>
          <li><strong>Multiple choice</strong> – tick the correct options; the student must pick exactly the correct ones.</li>
          <li><strong>Fill-in</strong> – accepted answers, one per line. Letter case and extra spaces are ignored.</li>
        </ul>
        <p>Points for a coding task = points × (tests passed / all tests) in the final grading.</p>
      </>,
    },
    {
      id: 'tests', title: 'Tests',
      body: <>
        <p>The program gets the <strong>test input on standard input</strong> and its standard output is compared with the expected output. The error output (stderr) is not compared.</p>
        <ul>
          <li>A task's tests are in two parts in the editor. <strong>Shown tests</strong> run on every submission during the exam. Students never see inputs or outputs, only the result (and each test, if "Students see the tests panel" is on).</li>
          <li><strong>Hidden tests</strong> run only in the final grading (when the exam ends or the student ends it). Move a test to the other part with the button next to it.</li>
          <li>The <strong>hint</strong> is shown to the student when that test fails.</li>
        </ul>
        <h3>Output comparison</h3>
        <div className="table-wrap"><table className="compact">
          <thead><tr><th>Mode</th><th>What is ignored</th><th>Expected <code>1 2\n3</code> – also passes</th></tr></thead>
          <tbody>
            <tr><td>Ignore spaces at line ends (recommended)</td><td>spaces/tabs at line ends, CRLF vs LF, blank lines at the end</td><td><code>1 2␠␠\n3\n\n</code></td></tr>
            <tr><td>Words/numbers only</td><td>all spacing and line breaks</td><td><code>1\n2 3</code></td></tr>
            <tr><td>Exact</td><td>nothing</td><td>only <code>1 2\n3</code></td></tr>
          </tbody>
        </table></div>
        <h3>How students see tests</h3>
        <div className="doc-squares">
          <span><TestSquare n={1} verdict="OK" /> correct</span>
          <span><TestSquare n={2} verdict="WA" /> wrong output</span>
          <span><TestSquare n={3} verdict="RE" /> runtime error</span>
          <span><TestSquare n={4} verdict="TLE" /> time limit exceeded</span>
          <span><TestSquare n={5} verdict="MLE" /> memory limit exceeded</span>
          <span><TestSquare n={6} verdict="SKIP" /> not run (e.g. compile error)</span>
          <span><TestSquare n={7} verdict={null} /> not submitted yet</span>
        </div>
        <p>Below the squares is the overall result, e.g. "Wrong output (66.67 %)" – the share of tests passed.</p>
        <h3>Duplicate test warning</h3>
        <p>When two tests of a task have the same input, the editor marks them with ⚠ – they test the same thing. With the same input but a different expected output, the tests contradict each other and one of them can never pass.</p>
      </>,
    },
    {
      id: 'reference', title: 'Reference solution and limits',
      body: <>
        <p>For a coding task (except SQL) you can write a <strong>reference solution</strong>. "Generate expected outputs and measure" runs it on every test input on the server, in the same sandbox as the students' code:</p>
        <ul>
          <li>its outputs are filled in as the tests' expected outputs (tests where it crashed or hit a limit are left as they were),</li>
          <li>you see the <strong>time</strong> (CPU) and <strong>memory</strong> it used for every test,</li>
          <li>limits with headroom are suggested (3× time, at least +1 s; 2× memory, at least +32 MB), applied with one click.</li>
        </ul>
        <p>"Add many tests at once": paste inputs separated by a <code>---</code> line and the tests are created with their outputs:</p>
        <pre className="code">{'3\n1 2 3\n---\n1\n42\n---\n5\n-1 -2 -3 -4 -5'}</pre>
        <h3>Input range and random tests</h3>
        <p>Under the instructions of a coding task, set the <strong>input range</strong>: each row of the table is one line of the program's input, in this order. Types: whole number, decimal number, list of whole numbers (on one line, separated by spaces; the count is a fixed number or the name of a whole number higher up) and text of lowercase letters (for text, "From – To" is its length).</p>
        <div className="table-wrap"><table className="compact">
          <thead><tr><th>Name</th><th>Type</th><th>From</th><th>To</th><th>Count</th></tr></thead>
          <tbody>
            <tr><td>n</td><td>whole number</td><td>1</td><td>100</td><td /></tr>
            <tr><td>numbers</td><td>list of whole numbers</td><td>-1000</td><td>1000</td><td>n</td></tr>
          </tbody>
        </table></div>
        <p>Students see the range right under the instructions:</p>
        <ol><li>n – whole number, 1 ≤ n ≤ 100</li><li>numbers – n whole numbers separated by spaces, each from −1000 to 1000</li></ol>
        <p>Then, at the reference solution, "Random tests from the input range" creates the chosen number of tests (hidden by default) and computes their outputs right away. The first test has everything at the minimum, the second at the maximum (a good time and memory test), the rest are random, e.g.:</p>
        <div className="doc-example">
          <div><div className="doc-label">Test 1 (minimums)</div><pre className="code">{'1\n-1000'}</pre></div>
          <div><div className="doc-label">Test 3 (random)</div><pre className="code">{'4\n17 -803 512 96'}</pre></div>
        </div>
        <p>Default limits (field left empty): Python and PHP 2 s and 256 MB, C# 3 s and 384 MB. .NET needs about 30–60 MB just to start, so do not set C# below 64 MB.</p>
      </>,
    },
    {
      id: 'python', title: 'Python',
      body: <>
        <p>Python 3. Read input with <code>input()</code> or <code>sys.stdin</code>, write with <code>print()</code>.</p>
        <Example code={PY} input={'3\n1 2 3'} output={'6'} labels={L} />
      </>,
    },
    {
      id: 'php', title: 'PHP',
      body: <>
        <p>PHP runs from the command line (not through a web server). One simple rule:</p>
        <ul>
          <li><strong>Code without a <code>&lt;?php</code> tag</strong> runs entirely as PHP. No tag needed – students write just the statements.</li>
          <li><strong>Code with a <code>&lt;?php</code> or <code>&lt;?=</code> tag</strong> is a normal PHP file: text outside the tags (e.g. HTML) is printed as it is. This is how tasks that generate HTML are tested.</li>
        </ul>
        <p>Read input with <code>fgets(STDIN)</code> or <code>stream_get_contents(STDIN)</code>, write with <code>echo</code>. Errors and warnings go to the error output, so they do not spoil the output comparison.</p>
        <Example code={PHP_PLAIN} input={'3\n1 2 3'} output={'6'} labels={L} />
        <Example code={PHP_HTML} output={PHP_HTML_OUT} labels={L} />
      </>,
    },
    {
      id: 'csharp', title: 'C#',
      body: <>
        <p>Current C# (.NET). Top-level code is enough (no <code>class Program</code> or <code>Main</code>), but a classic class with <code>Main</code> works too. <code>System</code>, <code>System.Collections.Generic</code>, <code>System.IO</code>, <code>System.Linq</code>, <code>System.Text</code> and <code>System.Threading.Tasks</code> are available automatically.</p>
        <Example code={CS} input={'3\n1 2 3'} output={'6'} labels={L} />
      </>,
    },
    {
      id: 'sql', title: 'SQL (MySQL)',
      body: <>
        <p>Every run gets its own throwaway database created from the <strong>task database</strong> (CREATE TABLE + INSERT). The student's query result is compared with the result of your <strong>reference solution</strong> in the test (columns and rows). If row order matters (ORDER BY in the task), tick "Row order matters".</p>
        <div className="doc-example">
          <div><div className="doc-label">Task database</div><pre className="code">{SQL_TEMPLATE}</pre></div>
          <div className="doc-io">
            <div><div className="doc-label">Reference solution</div><pre className="code">{SQL_REF}</pre></div>
            <div><div className="doc-label">Result</div><pre className="code">{SQL_OUT}</pre></div>
          </div>
        </div>
        <p>For INSERT/UPDATE/DELETE tasks give a <strong>check query</strong>: it runs after the student's solution and after yours, and their results are compared. E.g. for "move class 3.A to 4.A":</p>
        <div className="doc-example">
          <div><div className="doc-label">Reference solution</div><pre className="code">{SQL_UPDATE}</pre></div>
          <div className="doc-io"><div><div className="doc-label">Check query</div><pre className="code">{SQL_CHECK}</pre></div></div>
        </div>
        <p>"Extra data for this test" is loaded before the solution – this tests the same query on different table contents.</p>
      </>,
    },
    {
      id: 'live', title: 'During the exam',
      body: <>
        <ul>
          <li>The live table shows the best number of passed tests per task; ✓ for an answer, … if the student has only run code so far.</li>
          <li><strong>Flags</strong> (outside paste, Alt+Tab attempt, window not in front, another program on the desktop, …) only point to what is worth checking in the replay – they are not proof of cheating. On the right they are grouped by category (pasting, shortcuts, leaving the window, screen sharing, local AI, …); click a category to expand it, the number is how many flags it has. Click a student's count to see only theirs.</li>
          <li>If a student needs another laptop, they just log in there; the old session ends (and is recorded).</li>
        </ul>
      </>,
    },
    {
      id: 'student', title: 'Student app',
      body: <>
        <ul>
          <li>The app runs fullscreen on its own desktop. Window-switching shortcuts (Win, Alt+Tab, …) are blocked and recorded.</li>
          <li>The assignment is at the top, with arrows between questions in the top right (← 2/5 →). Tests are under the editor; on the right is the console with the Run and Submit buttons.</li>
          <li><strong>The console is a terminal</strong>: "Run" starts the program on the server and its output appears as it runs. When the program waits for input (<code>input()</code>, <code>Console.ReadLine()</code>, <code>fgets(STDIN)</code>), the student types it on the last line and presses Enter. Ctrl+D ends the input, Ctrl+C or "Stop" stops the program. A program may wait for input for up to 5 minutes. What the student typed into the program is shown with that run in the replay. For SQL tasks the console shows result tables as before.</li>
          <li><strong>End exam</strong>: a student can end the exam at any time. After a warning, the code in their editors is graded, the app closes and they cannot log in again. If it was a mistake, click "Let back in" next to their name in the live view.</li>
          <li><strong>Only through the app</strong>: the server gives the exam to no one without the app's connection (a browser, a script or another program get nothing) and accepts only code the app recorded being typed. Trying to use the server without the app, or submitting code that was not typed in the app, shows up as a flag.</li>
          <li><strong>Updates</strong>: a new version only has to be put on the server. The app downloads and installs it by itself when it starts, still on the login screen (never during an exam). The version is shown under the Log in button. The app accepts only a version signed with the developer's key, not just any program from the network.</li>
        </ul>
      </>,
    },
    {
      id: 'replay', title: 'Writing replay',
      body: <>
        <p>The replay plays the student's whole exam on one timeline. The strip above the graph shows which question the student had open (colour and question number), the lines show each question's code length. Pastes, time out of the window, runs/submissions and flags are marked too.</p>
        <p>The graph's time range defaults to that student's test (first to last activity). Change it with the "from/to" fields, the "Whole exam" button or by dragging across the graph. Clicking the graph jumps the replay to that time.</p>
        <p>The recording is downloaded in one piece when you open the student and played in the browser; while the exam runs, only what is new is fetched. Speed goes up to 1024×, and "Skip pauses" (on by default) jumps over the time the student was not writing.</p>
      </>,
    },
    {
      id: 'library', title: 'Question library',
      body: <>
        <p>The <strong>question library</strong> is shared by all teachers. In the exam editor, <strong>Add from library</strong> lets you pick questions (filter by kind, language and topic); they are added to the exam as a copy you can edit. <strong>Save to library</strong> on a task makes it available to the others.</p>
        <p>Questions can be imported from a JSON file (Question library page). Files in the repository's <code>question-library/</code> folder are loaded at every server start; their format and the rules for generating questions (also with AI) are in <code>question-library/AGENTS.md</code>.</p>
      </>,
    },
    {
      id: 'edupage', title: 'Importing students from EduPage',
      body: <>
        <p>In <strong>Classes → Import from EduPage</strong>, enter the school's address (e.g. <code>myschool</code> for myschool.edupage.org), your EduPage user name and password, and click "Load classes". Pick classes and import them: they are created with all their students, and you get login slips to print.</p>
        <p>The EduPage password is used for this one login only; the server does not store it. The server must be connected to the internet. If a class with the same name exists, only the students it is missing are added. Accounts with two-step verification are not supported.</p>
      </>,
    },
    {
      id: 'json', title: 'Import and export (JSON)',
      body: <>
        <p>An exam can be saved as JSON and imported later (e.g. next year). Format:</p>
        <pre className="code">{JSON_EXAMPLE}</pre>
      </>,
    },
  ];
}

export function Docs() {
  const { t, i18n } = useTranslation();
  const sections = i18n.language.startsWith('sk') ? sk() : en();
  return (
    <section className="docs">
      <h1>{t('teacher.nav.docs')}</h1>
      <div className="docs-layout">
        <nav className="docs-toc card" aria-label={t('teacher.nav.docs')}>
          <ol>
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#/docs/${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`doc-${s.id}`)?.scrollIntoView({ behavior: 'smooth' }); }}>{s.title}</a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="docs-body">
          {sections.map((s) => (
            <article key={s.id} id={`doc-${s.id}`} className="card">
              <h2>{s.title}</h2>
              {s.body}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
