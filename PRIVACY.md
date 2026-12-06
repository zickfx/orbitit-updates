# OrbitIt · Privacidad / Privacy

_Última actualización / Last updated: 2026-12-06_

**Español** · [English below](#english)

OrbitIt es gratuito y de código abierto. Funciona en tu equipo y no necesita cuenta. Tu configuración, presets, copias de seguridad, bitácora y registros se guardan solo en tu equipo (`%APPDATA%\OrbitIt` en Windows). OrbitIt nunca lee ni envía tus proyectos, archivos, nombre de usuario o nombre del equipo.

Solo se conecta a internet para lo siguiente:

| Qué | Cuándo | Qué se envía | A dónde |
|---|---|---|---|
| Buscar actualizaciones y arreglos | Cada pocas horas, con After Effects abierto | Nada propio: solo se descargan archivos públicos | GitHub (`zickfx/orbitit-updates`) |
| Sugerencias | Solo cuando tú las envías desde App | Tu mensaje, el contacto si lo escribes, versiones de OrbitIt y After Effects, idioma y, si lo marcas, las últimas líneas del registro sin rutas, usuarios, correos ni enlaces | Servidor de ZickFX (Cloudflare) → canal privado de Discord de ZickFX |
| Informes de error | Activados por defecto; se apagan en App › Sugerencias | El error y dónde ocurrió, versiones, idioma y un registro limpio como el anterior. Máximo 3 al día | Igual que las sugerencias |
| Recuento anónimo de uso | Activado por defecto, una vez al día; se apaga en App › Sugerencias | Un número al azar (no se puede relacionar contigo), versiones de OrbitIt, After Effects y Windows, idioma, canal (estable/beta) y cuántas veces se abrió la rueda, se ejecutaron acciones y hubo errores desde el último recuento | Servidor de ZickFX (Cloudflare D1) |
| Instalar EDITKIT | Solo si lo pides | Nada propio: solo se descarga el paquete público | GitHub (`zickfx/editkit-updates`) |

Como en cualquier conexión, los servidores ven tu dirección IP. ZickFX no la guarda; Cloudflare y GitHub la tratan según sus propias políticas.

**Para qué:** arreglar errores, saber qué versiones se usan y cómo funciona OrbitIt en cada versión de After Effects. Nunca se venden ni se comparten con terceros ni se usan para publicidad.

**Cuánto tiempo:** las sugerencias e informes se borran cuando dejan de ser útiles. El recuento anónimo guarda la última fecha de cada número al azar y totales por día.

**Tú decides:** los informes y el recuento vienen activados (el panel lo avisa una vez) y se apagan en App › Sugerencias en cualquier momento; al apagarlos no se envía nada más y se borra lo que estuviera pendiente. Para borrar todo lo local, borra la carpeta `%APPDATA%\OrbitIt` o usa el desinstalador. Para cualquier pregunta o para borrar algo que hayas enviado: https://zickfx.com/ o el Discord de ZickFX.

---

<a id="english"></a>**English**

OrbitIt is free and open source. It runs on your computer and needs no account. Your settings, presets, backups, logbook and logs stay on your computer only (`%APPDATA%\OrbitIt` on Windows). OrbitIt never reads or sends your projects, files, user name or computer name.

It only goes online for the following:

| What | When | What is sent | Where |
|---|---|---|---|
| Checking for updates and fixes | Every few hours, with After Effects open | Nothing of yours: public files are only downloaded | GitHub (`zickfx/orbitit-updates`) |
| Suggestions | Only when you send one from App | Your message, your contact if you type it, OrbitIt and After Effects versions, language and, if you tick it, the last lines of the log without paths, user names, e-mails or links | ZickFX server (Cloudflare) → ZickFX's private Discord channel |
| Error reports | On by default; turn them off in App › Suggestions | The error and where it happened, versions, language and a cleaned log as above. At most 3 a day | Same as suggestions |
| Anonymous usage count | On by default, once a day; turn it off in App › Suggestions | A random number (it can't be linked to you), OrbitIt, After Effects and Windows versions, language, channel (stable/beta) and how many times the wheel was opened, actions were run and errors happened since the last count | ZickFX server (Cloudflare D1) |
| Installing EDITKIT | Only if you ask for it | Nothing of yours: the public package is only downloaded | GitHub (`zickfx/editkit-updates`) |

As with any connection, servers see your IP address. ZickFX doesn't store it; Cloudflare and GitHub handle it under their own policies.

**Why:** to fix bugs and to know which versions are used and how OrbitIt works on each After Effects version. Never sold, shared with third parties or used for advertising.

**How long:** suggestions and reports are deleted once they are no longer useful. The anonymous count keeps the last date of each random number and daily totals.

**Your choice:** reports and the count come turned on (the panel says so once) and can be turned off in App › Suggestions at any time; once off, nothing else is sent and anything pending is deleted. To delete everything local, delete the `%APPDATA%\OrbitIt` folder or use the uninstaller. Questions, or to delete something you sent: https://zickfx.com/ or the ZickFX Discord.
