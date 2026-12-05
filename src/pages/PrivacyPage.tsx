import { Link } from 'react-router-dom';

export function PrivacyPage() {
  return (
    <div className="p-shell light">
      <div className="p-card p-wide prose">
        <h1>Ochrana údajů a informace pro školy</h1>
        <h2>Žáci</h2>
        <ul>
          <li>Žáci se nepřihlašují e-mailem ani heslem. Pro hru se vytvoří anonymní relace s náhodným identifikátorem.</li>
          <li>Ukládá se pouze zadaná přezdívka, odpovědi, časy a výsledky. Nesbíráme datum narození, e-mail ani polohu.</li>
          <li>Doporučujeme používat přezdívky nebo křestní jména, ne celá jména.</li>
          <li>Aplikace neobsahuje reklamu ani sledovací nástroje třetích stran.</li>
          <li>Výsledky vidí učitel, který soutěž vytvořil. Žákům se žebříček zobrazí jen podle nastavení učitele.</li>
        </ul>
        <h2>Učitelé</h2>
        <ul>
          <li>Pro účet učitele se ukládá e-mail, zobrazované jméno a vytvořený obsah.</li>
          <li>Učitel může svá data kdykoli exportovat a účet smazat (Nastavení účtu).</li>
          <li>Výsledky ukončených soutěží se automaticky mažou po nastavené době uchování (výchozí 365 dní). Anonymní relace žáků se ruší po 30 dnech.</li>
        </ul>
        <h2>Před použitím ve škole</h2>
        <p>Správcem osobních údajů žáků je zpravidla škola. Před nasazením ověřte pravidla školy, právní základ zpracování (GDPR),
          podmínky zpracovatele (provozovatel serveru Supabase a hostingu) a umístění dat (zvolte region v EU). Tato stránka není právní poradenství.</p>
        <p><Link to="/">Zpět</Link></p>
      </div>
    </div>
  );
}
