(function () {
  "use strict";

  if (window.MyBusFinderWelcome) return;

  var STYLE_ID = "mbf-welcome-styles";
  var OVERLAY_ID = "mbf-welcome-overlay";
  var TRANSITION_MS = 280;

  var FIREBASE_CONFIG = {
    apiKey: "AIzaSyCXA5YC8HPnZ-Ws3kvKtngM1kCj-5C6yDY",
    authDomain: "mybusfinder-becabdev.firebaseapp.com",
    projectId: "mybusfinder-becabdev",
    storageBucket: "mybusfinder-becabdev.firebasestorage.app",
    messagingSenderId: "838241151551",
    appId: "1:838241151551:web:35836e3f314a7967df268a",
  };

  function ensureFirebase() {
    if (!window.firebase || !firebase.auth) {
      console.error(
        "[MBF] Le SDK Firebase (compat) n'est pas chargé "
      );
      return null;
    }
    if (!firebase.apps.length) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }
    return firebase;
  }

  function getDb() {
    var fb = ensureFirebase();
    if (!fb) return null;
    if (!firebase.firestore) {
      console.error(
        "[MBF] Le SDK Firestore n'est pas chargé. " +
        "Ajoute firebase-firestore-compat.js avant ce script."
      );
      return null;
    }
    return firebase.firestore();
  }

  function saveUserProfile(uid, data) {
    var db = getDb();
    if (!db) return Promise.resolve();
    return db.collection("users").doc(uid).set(data, { merge: true });
  }

  var HEADER_ICONS = [
    // bus
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="5" width="18" height="12" rx="2"/>
        <circle cx="7" cy="17" r="1.5"/>
        <circle cx="17" cy="17" r="1.5"/>
        </svg>
        `,
    // document
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"></path>
      <path d="M14 3v5h5"></path>
      <line x1="9" y1="13" x2="15" y2="13"></line>
      <line x1="9" y1="17" x2="15" y2="17"></line>
    </svg>`,
    // connexion
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="8" r="4"></circle>
      <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"></path>
    </svg>`,
    // cafe
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 9h13v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"></path>
      <path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"></path>
      <path d="M8 2c0 1-1 1-1 2s1 1 1 2"></path>
      <path d="M12 2c0 1-1 1-1 2s1 1 1 2"></path>
    </svg>`,
  ];
  var HEADER_TITLES = ["Bienvenue", "Conditions d'Utilisation", "Connexion", "Soutenir le projet"];

  var CSS = `
    @import url("https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap");

    #${OVERLAY_ID} {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 999999;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 0;
      background-color: #000000d4;
      opacity: 0;
      transition: opacity ${TRANSITION_MS}ms ease;
      font-family: "Outfit", sans-serif;
      color: #2d232e;
    }
    #${OVERLAY_ID}.mbf-is-open { opacity: 1; }
    #${OVERLAY_ID} * { box-sizing: border-box; }

    #${OVERLAY_ID} .mbf-card {
      width: 100%;
      height: 100%;
      max-height: 100%;
      background-color: #fff;
      border-radius: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      box-shadow: 0 25px 50px rgba(0, 0, 0, 0.25);
      transform: scale(0.88);
      transition: transform ${TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    #${OVERLAY_ID}.mbf-is-open .mbf-card { transform: scale(1); }

    #${OVERLAY_ID} .mbf-progress { display: flex; gap: 6px; padding: 16px 28px 0; flex-shrink: 0; }
    #${OVERLAY_ID} .mbf-dot {
      height: 4px;
      flex: 1;
      border-radius: 99px;
      background-color: #dfdad7;
      overflow: hidden;
    }
    #${OVERLAY_ID} .mbf-dot:after {
      content: "";
      display: block;
      height: 100%;
      width: 0;
      background-color: #750550;
      transition: width 0.35s ease;
    }
    #${OVERLAY_ID} .mbf-dot.is-active:after,
    #${OVERLAY_ID} .mbf-dot.is-done:after { width: 100%; }

    #${OVERLAY_ID} .mbf-header {
      padding: 16px 28px;
      display: flex;
      align-items: center;
      gap: 10px;
      border-bottom: 1px solid #ddd;
      flex-shrink: 0;
    }
    #${OVERLAY_ID} .mbf-header-icon {
      width: 26px;
      height: 26px;
      flex-shrink: 0;
      color: #750550;
      display: flex;
      transition: opacity 0.15s ease;
    }
    #${OVERLAY_ID} .mbf-header-icon svg { width: 100%; height: 100%; }
    #${OVERLAY_ID} .mbf-header-title { font-weight: 700; font-size: 1.0625rem; transition: opacity 0.15s ease; }

    #${OVERLAY_ID} .mbf-body {
      padding: 8px 28px 32px;
      overflow-y: auto;
      flex: 1;
      scrollbar-width: thin;
    }
    #${OVERLAY_ID} .mbf-body::-webkit-scrollbar { width: 10px; }
    #${OVERLAY_ID} .mbf-body::-webkit-scrollbar-thumb {
      border-radius: 99px;
      background-color: #ddd;
      border: 3px solid #fff;
    }

    #${OVERLAY_ID} .mbf-step { display: none; min-height: 100%; flex-direction: column; }
    #${OVERLAY_ID} .mbf-step.is-active { display: flex; animation: mbf-step-in 0.32s ease both; }
    #${OVERLAY_ID} .mbf-step.is-leaving { display: flex; animation: mbf-step-out 0.18s ease both; }

    @keyframes mbf-step-in {
      from { opacity: 0; transform: translateY(10px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes mbf-step-out {
      from { opacity: 1; transform: translateY(0); }
      to   { opacity: 0; transform: translateY(-6px); }
    }

    #${OVERLAY_ID} .mbf-hero { text-align: center; margin: auto 0; padding: 24px 0; }
    #${OVERLAY_ID} .mbf-route svg { width: 100%; max-width: 280px; height: auto; display: block; margin: 0 auto 24px; }
    #${OVERLAY_ID} .mbf-hero h1 { font-size: 1.75rem; line-height: 1.25; font-weight: 800; margin: 0 0 12px; }
    #${OVERLAY_ID} .mbf-hero p {
      margin: 0;
      color: #6b5f63;
      font-size: 1rem;
      line-height: 1.6;
      max-width: 34ch;
      margin-inline: auto;
    }

    #${OVERLAY_ID} .mbf-rtf { padding-top: 16px; }
    #${OVERLAY_ID} .mbf-rtf p { margin: 0 0 14px; line-height: 1.65; font-size: 0.95rem; }
    #${OVERLAY_ID} .mbf-rtf h3 { font-size: 1rem; font-weight: 700; margin: 22px 0 8px; }
    #${OVERLAY_ID} .mbf-rtf h3:first-child { margin-top: 0; }
    #${OVERLAY_ID} .mbf-rtf ul { margin: 0 0 14px; padding-left: 20px; }
    #${OVERLAY_ID} .mbf-rtf li { line-height: 1.6; font-size: 0.95rem; margin-bottom: 4px; }

    #${OVERLAY_ID} .mbf-auth { display: flex; flex-direction: column; gap: 18px; padding-top: 12px; height: 100%; }
    #${OVERLAY_ID} .mbf-auth-logo { text-align: center; margin-bottom: 4px; }
    #${OVERLAY_ID} .mbf-auth-logo img { max-width: 400px; width: 100%; margin: 0 auto; display: block; }

    #${OVERLAY_ID} .mbf-auth-tabs { display: flex; gap: 8px; background-color: #f3f0ef; border-radius: 10px; padding: 4px; }
    #${OVERLAY_ID} .mbf-auth-tab {
      flex: 1;
      border: 0;
      background: transparent;
      padding: 10px;
      border-radius: 8px;
      font-family: "Outfit", sans-serif;
      font-weight: 600;
      font-size: 0.9rem;
      color: #6b5f63;
      cursor: pointer;
      transition: background-color 0.15s ease, color 0.15s ease;
    }
    #${OVERLAY_ID} .mbf-auth-tab.is-active { background-color: #fff; color: #750550; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }

    #${OVERLAY_ID} .mbf-auth-panel { display: none; flex-direction: column; gap: 14px; }
    #${OVERLAY_ID} .mbf-auth-panel.is-active { display: flex; }

    #${OVERLAY_ID} .mbf-auth label {
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 0.85rem;
      font-weight: 600;
      color: #2d232e;
    }
    #${OVERLAY_ID} .mbf-auth input {
      font-family: "Outfit", sans-serif;
      font-size: 0.95rem;
      padding: 11px 12px;
      border-radius: 8px;
      border: 1px solid #ddd;
      outline: none;
      transition: border-color 0.15s ease;
    }
    #${OVERLAY_ID} .mbf-auth input:focus { border-color: #750550; }

    #${OVERLAY_ID} .mbf-auth-signup-fields { display: none; flex-direction: column; gap: 14px; }
    #${OVERLAY_ID} .mbf-auth-signup-fields.is-visible { display: flex; }

    #${OVERLAY_ID} .mbf-auth-divider { display: flex; align-items: center; gap: 10px; color: #a89ea1; font-size: 0.8rem; }
    #${OVERLAY_ID} .mbf-auth-divider:before,
    #${OVERLAY_ID} .mbf-auth-divider:after { content: ""; flex: 1; height: 1px; background-color: #ddd; }

    #${OVERLAY_ID} .mbf-btn-google {
      background-color: #fff;
      border: 1px solid #ddd;
      color: #2d232e;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      width: 100%;
    }
    #${OVERLAY_ID} .mbf-btn-google svg { width: 18px; height: 18px; }
    #${OVERLAY_ID} .mbf-btn-google:hover,
    #${OVERLAY_ID} .mbf-btn-google:focus-visible { background-color: #f7f5f4; }

    #${OVERLAY_ID} .mbf-auth-submit { width: 100%; }

    #${OVERLAY_ID} .mbf-auth-error {
      color: #b3261e;
      font-size: 0.85rem;
      margin: -6px 0 0;
      min-height: 1.1em;
    }

    #${OVERLAY_ID} .mbf-auth-hint {
      color: #6b5f63;
      font-size: 0.85rem;
      line-height: 1.5;
      margin: 0;
    }

    /* ---- Page de dons ---- */
    #${OVERLAY_ID} .mbf-thanks { text-align: center; margin: auto 0; padding: 24px 0; }
    #${OVERLAY_ID} .mbf-thanks h2 { font-size: 1.4rem; font-weight: 800; margin: 0 0 12px; }
    #${OVERLAY_ID} .mbf-thanks p { color: #6b5f63; font-size: 0.95rem; line-height: 1.65; max-width: 36ch; margin: 0 auto; }
    #${OVERLAY_ID} .mbf-thanks p + p { margin-top: 10px; }

    #${OVERLAY_ID} .mbf-footer-wrap { position: relative; flex-shrink: 0; }
    #${OVERLAY_ID} .mbf-footer-wrap:before {
      content: "";
      display: block;
      position: absolute;
      top: -40px;
      left: 0;
      right: 0;
      height: 40px;
      background-image: linear-gradient(to top, rgba(255, 255, 255, 0.9), transparent);
      pointer-events: none;
    }
    #${OVERLAY_ID} .mbf-footer {
      padding: 18px 28px 24px;
      display: none;
      align-items: center;
      justify-content: flex-end;
      gap: 12px;
      border-top: 1px solid #ddd;
    }
    #${OVERLAY_ID} .mbf-footer.is-active { display: flex; }

    #${OVERLAY_ID} .mbf-footer[data-footer="2"] {
      justify-content: space-between;
    }

    #${OVERLAY_ID} .mbf-btn-link {
      display: none;
      background-color: transparent;
      border: 0;
      padding: 12px 0;
      color: #750550;
      font-weight: 600;
      font-size: 0.9rem;
      text-decoration: underline;
      cursor: pointer;
    }
    #${OVERLAY_ID} .mbf-btn-link.is-visible {
      display: inline-block;
    }
    #${OVERLAY_ID} .mbf-btn-link:hover,
    #${OVERLAY_ID} .mbf-btn-link:focus-visible {
      color: #4a0433;
    }

    #${OVERLAY_ID} .mbf-btn {
      padding: 12px 22px;
      border-radius: 8px;
      background-color: transparent;
      border: 0;
      font-weight: 600;
      font-size: 0.95rem;
      cursor: pointer;
      transition: background-color 0.15s ease, transform 0.1s ease;
      font-family: "Outfit", sans-serif;
    }
    #${OVERLAY_ID} .mbf-btn:active { transform: scale(0.97); }

    #${OVERLAY_ID} .mbf-btn-ghost:hover,
    #${OVERLAY_ID} .mbf-btn-ghost:focus-visible { background-color: #dfdad7; }

    #${OVERLAY_ID} .mbf-btn-primary { background-color: #750550; color: #fff; }
    #${OVERLAY_ID} .mbf-btn-primary:hover,
    #${OVERLAY_ID} .mbf-btn-primary:focus-visible { background-color: #4a0433; }

    #${OVERLAY_ID} .mbf-btn-coffee {
      background-color: #ffdd00;
      color: #2d232e;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    #${OVERLAY_ID} .mbf-btn-coffee svg { width: 18px; height: 18px; }
    #${OVERLAY_ID} .mbf-btn-coffee:hover,
    #${OVERLAY_ID} .mbf-btn-coffee:focus-visible { background-color: #e6c700; }

    @media (prefers-reduced-motion: reduce) {
      #${OVERLAY_ID} { transition: none; }
      #${OVERLAY_ID} .mbf-card { transition: none; }
      #${OVERLAY_ID} .mbf-step.is-active,
      #${OVERLAY_ID} .mbf-step.is-leaving { animation: none; }
    }
  `;

var stepWelcome = `
  <section class="mbf-step is-active" data-step="0">
  <img id="mbf-hero-img" src="src/iphone-screen-welcome.png" alt="MBF Screenshot Welcome" style="width: 100%; max-width: 600px; align-self: anchor-center; height: auto; margin-bottom: 24px;">
    <div class="mbf-hero">
      <h1 id="mbf-hero-title">Le bus arrive à quelle heure ?</h1>
      <p id="mbf-hero-text">Cette question, vous ne la poserez même plus. My Bus Finder redéfinit la façon dont vous naviguez avec les transports en commun. Plus simple, plus rapide, plus efficace.</p>
    </div>
  </section>
`;


var stepTerms = `
    <section class="mbf-step" data-step="1">
        <div class="mbf-rtf">

        <h2>Bienvenue sur My Bus Finder !</h2>
        <p>En continuant, vous acceptez la Politique de Confidentialité consultable <a href="Policonf.pdf" target="_blank">en cliquant ici</a>.</p>

        <h2>Conditions Générales d'Utilisation</h2>

        <p><strong>Dernière mise à jour : 22 octobre 2026</strong></p>

        <p>
            Bienvenue sur <strong>My Bus Finder</strong>. En utilisant cette application,
            vous acceptez les présentes Conditions Générales d'Utilisation, ci-après
            dénommées les « CGU ».
        </p>

        <p>
            Si vous n'acceptez pas ces conditions, nous vous invitons à ne pas utiliser
            le service.

        </p>

        <h3>1. Éditeur du service</h3>

        <p>
            My Bus Finder est édité par :
            <strong>Becab Development</strong><br>
            Mohamed el Bechir ABIDI<br>
            Entrepreneur individuel / Auto-entrepreneur<br>
            SIREN : 999 304 751<br>
            22 Boulevard du Riou<br>
            06400 Cannes - France<br>
            Email :
            <a href="mailto:bechir.abidi06@gmail.com">bechir.abidi06@gmail.com</a>
        </p>

        <p>
            Le service est hébergé et exploité techniquement par
            <strong>BecabDev Solutions Web</strong>, localisé au siège social de l'entreprise, activité / entité technique
            rattachée à Becab Development.
            L'appel des API My Bus Finder depuis un service externe vaut acceptation des présentes CGU.
            Une mention "Powered by My Bus Finder" ou équivalent devra être affichée sur le service externe de manière visible, sauf accord écrit préalable de Becab Development.
        </p>

        <h3>2. Description du service</h3>

        <p>
            My Bus Finder est une application d'information sur les transports en commun.
            Elle permet notamment, selon les données disponibles, de consulter :
        </p>

        <ul>
            <li>les lignes de transport ;</li>
            <li>les arrêts ;</li>
            <li>les horaires théoriques ou estimés ;</li>
            <li>les prochains passages ;</li>
            <li>la position des véhicules en temps réel ;</li>
            <li>les destinations des véhicules ;</li>
            <li>les informations relatives aux perturbations ou au trafic ;</li>
            <li>des signalements communautaires d'incidents (retard, panne, accident, etc.), publiés par les utilisateurs ;</li>
            <li>des informations techniques ou historiques concernant certains véhicules.</li>
        </ul>

        <p>
            Les fonctionnalités disponibles peuvent varier selon les réseaux de transport,
            les données accessibles et les évolutions de l'application.
        </p>

        <p>
            L'accès à My Bus Finder nécessite la création et la connexion à un compte
            <strong>BecabConnect</strong>, tel que décrit à l'article 11 des présentes CGU.
        </p>

        <h3>3. Sources des données de transport</h3>

        <p>
            My Bus Finder utilise notamment des données de transport de développement aux formats
            <strong>GTFS</strong> et <strong>GTFS Realtime (GTFS-RT)</strong>, ainsi que
            d'autres données ou services mis à disposition par des opérateurs de transport,
            autorités organisatrices, fournisseurs de données ou sources publiques.
        </p>

        <p>
            My Bus Finder utilise des formats de données propriétaires (appelés « <strong>MBF Setvars</strong> ») 
            pour certaines fonctionnalités, notamment pour les informations des véhicules, les 
            paramètres personnels ainsi que pour les fonctionnalités liées à l'expérience utilisateur.
            Ces paramètres personnels sont désormais rattachés à votre compte BecabConnect
            lorsque vous êtes connecté, afin d'être conservés et synchronisés entre vos usages
            de l'application.
        </p>

        <p>
            Certaines données affichées par My Bus Finder proviennent donc de tiers.
            My Bus Finder peut agréger, traiter, organiser et présenter ces données afin
            de faciliter leur consultation.
        </p>

        <p>
            L'affichage d'un réseau de transport, d'une marque, d'un nom ou d'un logo
            ne signifie pas nécessairement qu'il existe un partenariat, une affiliation
            ou une approbation officielle entre My Bus Finder et l'organisme concerné.
            Toute association ou affiliation implicite est purement fortuite et ne saurait être interprétée comme une approbation officielle.
        </p>

        <h3>4. Fiabilité et caractère informatif des données</h3>

        <p>
            Les informations affichées par My Bus Finder sont fournies à titre informatif.
            Nous faisons notre possible pour afficher des données fiables et actualisées,
            mais nous ne pouvons garantir leur exactitude, leur exhaustivité ou leur
            disponibilité permanente.
        </p>

        <p>
            Les horaires, positions et temps d'arrivée peuvent varier par rapport à la
            réalité, notamment en raison de :
        </p>

        <ul>
            <li>retards liés au trafic ;</li>
            <li>travaux ou déviations temporaires ;</li>
            <li>incidents sur le réseau de transport ;</li>
            <li>modifications d'horaires ;</li>
            <li>retards de transmission des données ;</li>
            <li>pannes ou coupures des systèmes GPS des véhicules ;</li>
            <li>erreurs provenant des sources de données ;</li>
            <li>indisponibilité temporaire d'un service tiers.</li>
        </ul>

        <p>
            Une position affichée sur la carte ne garantit pas qu'un véhicule soit
            effectivement présent à cette position au moment de la consultation.
            Il peut exister un décalage entre la position affichée et la position réelle du véhicule.
        </p>

        <p>
            De même, un horaire ou un temps d'arrivée affiché ne constitue pas une
            garantie de passage ou de ponctualité.
        </p>

        <p>
            Pour toute information importante concernant un déplacement, nous vous
            recommandons de consulter également les sources officielles du réseau de
            transport concerné.
            My Bus Finder et Becab Development ne sauraient être tenus responsable pour tout litige ou préjudice résultant de l'utilisation des informations affichées par l'application.
            Becab Development n'assure aucunement le service client des réseaux de transport et ne peut être tenu responsable de l'absence d'assistance ou d'information de la part des opérateurs de transport.
        </p>

        <h3>5. Responsabilité</h3>

        <p>
            My Bus Finder est un outil d'information et d'aide à la consultation des
            données de transport.
        </p>

        <p>
            L'utilisateur reste responsable de l'organisation de ses déplacements et
            des décisions prises sur la base des informations affichées par l'application.
        </p>

        <p>
            Dans les limites autorisées par la législation applicable, Becab Development
            ne pourra être tenu responsable notamment :
        </p>

        <ul>
            <li>d'un bus, tramway ou autre véhicule manqué ;</li>
            <li>d'un retard ou d'une annulation de transport ;</li>
            <li>d'une correspondance manquée ;</li>
            <li>d'une donnée incorrecte, incomplète ou indisponible ;</li>
            <li>d'une erreur de localisation d'un véhicule ;</li>
            <li>d'une indisponibilité temporaire de l'application ;</li>
            <li>d'un dysfonctionnement d'un réseau de transport ;</li>
            <li>d'une erreur provenant d'une source de données tierce ;</li>
            <li>d'un signalement communautaire inexact, périmé, illicite ou publié par un autre utilisateur, dont l'auteur est seul responsable (article 12 bis) ;</li>
            <li>de l'utilisation que vous faites des signalements ou photos publiés par d'autres utilisateurs ;</li>
            <li>d'une indisponibilité temporaire du service BecabConnect ou de son fournisseur d'hébergement.</li>
        </ul>

        <p>
            Aucune disposition des présentes CGU ne vise à exclure ou limiter une
            responsabilité qui ne pourrait légalement être exclue ou limitée.
        </p>

        <h3>6. Géolocalisation</h3>

        <p>
            My Bus Finder peut vous proposer d'utiliser la géolocalisation de votre
            appareil afin d'améliorer certaines fonctionnalités, notamment pour afficher
            les arrêts ou informations situés à proximité de votre position.
        </p>

        <p>
            La géolocalisation est facultative. Vous pouvez refuser son utilisation ou
            retirer votre autorisation à tout moment depuis les paramètres de votre
            navigateur ou de votre appareil.
        </p>

        <p>
            <strong>Votre position n'est pas suivie ni stockée en continu sur nos serveurs.</strong>
            Pour les fonctionnalités d'information (arrêts à proximité, centrage de la carte),
            votre position est utilisée uniquement localement sur votre appareil.
        </p>

        <p>
            <strong>Exception : les signalements communautaires.</strong>
            Lorsque vous envoyez un signalement (article 12 bis), la position de votre appareil
            à cet instant (coordonnées et précision) est transmise à nos serveurs et enregistrée
            avec le signalement afin de l'afficher sur la carte. Elle est visible par les autres
            utilisateurs sous la forme d'un point sur la carte et supprimée avec le signalement.
            Seule la position au moment de l'envoi est enregistrée.
        </p>

        <p>
            Le refus de la géolocalisation peut limiter certaines fonctionnalités,
            notamment l'affichage automatique des arrêts proches de vous.
        </p>

        <h3>7. Données personnelles et respect de la vie privée</h3>

        <p>
            My Bus Finder accorde une attention particulière à la protection de votre
            vie privée et de vos données personnelles. Votre vie privée est notre priorité, et nous nous engageons à respecter la réglementation applicable en matière de protection des données.
        </p>

        <p>
            L'utilisation de My Bus Finder nécessite la création d'un compte
            <strong>BecabConnect</strong>, commun aux différents services édités par
            Becab Development. Dans ce cadre, les données suivantes sont collectées :
        </p>

        <ul>
            <li>votre <strong>nom</strong> et votre <strong>prénom</strong>, notamment afin de personnaliser votre expérience au sein de l'application et des autres services BecabConnect ;</li>
            <li>votre <strong>âge</strong>, à des fins statistiques et d'amélioration du service ;</li>
            <li>vos identifiants de connexion, favoris, paramètres et préférences, afin de les conserver et de les synchroniser entre vos appareils et les services BecabConnect;</li>
            <li>le contenu de vos <strong>signalements communautaires</strong> : type, note, photo facultative, position au moment de l'envoi, date et heure, confirmations reçues ;</li>
            <li>le <strong>nom de votre compte BecabConnect</strong>, affiché publiquement avec chacun de vos signalements.</li>
        </ul>

        <p>
            Les signalements (y compris leur photo et le nom de leur auteur) sont visibles par tous
            les utilisateurs et supprimés automatiquement environ deux heures après leur publication
            ou leur dernière confirmation. La suppression effective peut intervenir avec un délai
            technique. Les métadonnées des photos (dont la position éventuelle) ne sont pas conservées.
            Vos signalements restent rattachés à votre compte BecabConnect : Becab Development peut
            conserver les données d'identification nécessaires et les communiquer aux autorités
            judiciaires sur réquisition, conformément à la loi.
            Becab Development s'engage à collaborer avec les autorités en cas de signalement d'activité illicite ou de violation des présentes CGU, et à fournir les informations nécessaires pour identifier l'auteur d'un signalement.
        </p>

        <p>
            Ces données sont hébergées et traitées via <strong>Firebase</strong>, service
            proposé par Google, utilisé notamment pour l'authentification et le stockage
            des données de compte. Ce traitement est susceptible d'entraîner un transfert
            de données vers des serveurs situés hors de l'Union européenne, encadré par les
            garanties prévues par Google dans le cadre de Firebase.
        </p>

        <p>
            Le compte BecabConnect étant commun à plusieurs services édités par Becab
            Development, les données que vous renseignez peuvent être utilisées pour
            l'ensemble de ces services, dans les limites décrites par la Politique de
            confidentialité.
        </p>

        <p>
            Par ailleurs, certains services techniques nécessaires au fonctionnement de
            l'application, ainsi que des services de mesure d'audience, peuvent traiter
            certaines données techniques conformément à leurs propres conditions et à la
            réglementation applicable.
        </p>

        <p>
            Conformément à la réglementation applicable, vous disposez d'un droit d'accès,
            de rectification, de suppression et de portabilité de vos données, ainsi que
            du droit de retirer votre consentement ou de demander la suppression de votre
            compte BecabConnect à tout moment, en nous contactant à l'adresse indiquée à
            l'article 19.
        </p>

        <p>
            Les modalités détaillées relatives aux données personnelles, aux finalités
            des traitements, aux destinataires, aux durées de conservation et à vos droits
            sont précisées dans la Politique de confidentialité de My Bus Finder.
        </p>

        <p>
          <strong>Becab Development ne collecte pas de données personnelles sensibles au-delà de celles nécessaires au fonctionnement de BecabConnect, et ne vend et ne vendra jamais vos informations à des tiers.</strong>
        </p>

        <h3>8. Cookies et technologies similaires</h3>

        <p>
            My Bus Finder utilise des cookies et/ou des technologies similaires.
        </p>

        <p>
            Certains cookies peuvent être nécessaires au bon fonctionnement du service,
            notamment pour mémoriser certains choix, assurer votre connexion à votre
            compte BecabConnect ou garantir des fonctionnalités techniques.
        </p>

        <p>
            L'application utilise également, le cas échéant et conformément à vos choix,
            des outils de mesure d'audience tels que <strong>Google Analytics</strong>.
        </p>

        <p>
            Lorsque la réglementation applicable exige votre consentement avant le dépôt
            ou la lecture de certains cookies ou traceurs, votre consentement est demandé
            avant leur utilisation.
        </p>

        <p>
            Vous pouvez modifier vos préférences relatives aux cookies à tout moment
            depuis l'outil de gestion des cookies mis à votre disposition, lorsqu'il est
            disponible.
        </p>

        <h3>9. Services et technologies tiers</h3>

        <p>
            Afin de fonctionner, My Bus Finder peut utiliser différents services,
            bibliothèques, infrastructures ou fournisseurs tiers, notamment :
        </p>

        <ul>
            <li>Cloudflare ;</li>
            <li>Google Analytics ;</li>
            <li><strong>Firebase</strong> (Google), pour l'authentification et l'hébergement des données liées au compte BecabConnect ;</li>
            <li>Leaflet ;</li>
            <li>MapLibre ;</li>
            <li>des services CDN ;</li>
            <li>des fournisseurs de données GTFS et GTFS Realtime ;</li>
            <li>d'autres services techniques nécessaires au fonctionnement de l'application.</li>
        </ul>

        <p>
            Ces services peuvent évoluer au fil du développement de My Bus Finder.
            Nous accordons une importance particulière à la sélection de nos partenaires et fournisseurs tiers, en privilégiant ceux qui respectent la confidentialité des utilisateurs et la sécurité des données.
            En majorité, ces services sont à source ouverte (open source) pour favoriser la transparence et la confiance dans l'utilisation de l'application.
        </p>

        <p>
            Certains fournisseurs tiers peuvent traiter des données techniques,
            telles que l'adresse IP, le type de navigateur, les informations relatives
            à l'appareil ou des données nécessaires à la fourniture de leurs services.
        </p>

        <p>
            Ces traitements sont susceptibles d'être soumis aux politiques de
            confidentialité et conditions d'utilisation propres aux fournisseurs concernés.
        </p>

        <h3>10. Publicité</h3>

        <p>
            My Bus Finder peut intégrer des publicités à l'avenir afin de contribuer au
            financement, au maintien et au développement du service.
        </p>

        <p>
            Si des services publicitaires utilisant des cookies ou d'autres traceurs
            nécessitant votre consentement sont mis en place, les utilisateurs seront
            informés conformément à la réglementation applicable avant l'activation des
            traceurs concernés.
        </p>

        <p>
            La présente disposition pourra être complétée ou modifiée lors de la mise en
            place effective d'un service publicitaire.
        </p>

        <h3>11. Compte utilisateur BecabConnect</h3>

        <p>
            L'accès et l'utilisation de My Bus Finder nécessitent la création d'un compte
            <strong>BecabConnect</strong>. Ce compte est commun aux différents services
            édités par Becab Development et permet notamment d'enregistrer et de
            synchroniser vos favoris, vos paramètres et vos préférences d'utilisation.
        </p>

        <p>
            La création d'un compte BecabConnect est <strong>obligatoire</strong> pour
            accéder aux fonctionnalités de l'application. Sans compte, l'accès au service
            n'est pas possible.
        </p>

        <p>
            Lors de la création de votre compte, il vous est demandé de renseigner votre
            nom, votre prénom ainsi que votre âge. Ces informations sont utilisées afin de
            personnaliser votre expérience au sein des services BecabConnect et à des fins
            statistiques, comme précisé à l'article 7.
        </p>

        <p>
            Vous vous engagez à fournir des informations exactes lors de la création de
            votre compte et à les maintenir à jour. Vous êtes responsable de la
            confidentialité de vos identifiants de connexion et de toute activité réalisée
            depuis votre compte.
        </p>

        <p>
            Vous pouvez demander la suppression de votre compte BecabConnect à tout moment
            en contactant Becab Development à l'adresse indiquée à l'article 19. La
            suppression du compte peut entraîner la perte de vos favoris, paramètres et
            autres données associées.
        </p>

        <p>
            Becab Development se réserve le droit de suspendre ou de supprimer un compte
            BecabConnect en cas d'utilisation non conforme aux présentes CGU, sans préjudice
            d'éventuelles poursuites judiciaires.
        </p>

        <p>
            Les présentes CGU et la Politique de confidentialité pourront être mises à jour
            afin de prendre en compte l'évolution des fonctionnalités liées au compte
            BecabConnect.
        </p>

        <h3>12. Utilisation raisonnable du service</h3>

        <p>
            Vous vous engagez à utiliser My Bus Finder de manière raisonnable, légale et
            conforme à la finalité du service.
        </p>

        <p>Il est formellement interdit de :</p>

        <ul>
            <li>perturber ou tenter de perturber le fonctionnement du service ;</li>
            <li>tenter d'accéder sans autorisation aux systèmes de l'application ou au compte BecabConnect d'un autre utilisateur ;</li>
            <li>contourner les mesures techniques ou de sécurité ;</li>
            <li>effectuer une extraction massive ou abusive des données ;</li>
            <li>utiliser des robots ou scripts susceptibles de surcharger le service afin de nuire à son fonctionnement ;</li>
            <li>utiliser le service à des fins illégales ;</li>
            <li>opérer à l'ingénierie inverse ou à la décompilation du code de la logique métier (back-end) ;</li>
            <li>créer un compte BecabConnect en usurpant l'identité d'un tiers ou en fournissant des informations volontairement inexactes ;</li>
            <li>porter atteinte aux droits de Becab Development ou de tiers.</li>
        </ul>

        <p>
            Becab Development se réserve le droit de suspendre ou d'interrompre l'accès
            au service en cas d'utilisation abusive ou non conforme aux présentes CGU.
            <strong>Des poursuites judiciaires pourront être engagées en cas de violation des droits de Becab Development ou de tiers.</strong>
        </p>

        <h3>12 bis. Signalements communautaires</h3>

        <p>
            My Bus Finder permet aux utilisateurs connectés de publier des signalements géolocalisés
            (retard, véhicule en panne, véhicule bondé, accident ou blocage, déviation, passage supprimé,
            incident voyageur, autre), accompagnés d'une note et d'une photo facultatives, et de confirmer
            les signalements d'autres utilisateurs (« Toujours là »).
        </p>

        <p>
            <strong>Fonctionnement.</strong> Chaque signalement est visible par tous les utilisateurs du
            réseau concerné, avec le nom du compte BecabConnect de son auteur. Il est supprimé automatiquement
            environ deux heures après sa publication ou sa dernière confirmation. Son auteur peut le
            supprimer à tout moment.
        </p>

        <p><strong>Contenus interdits.</strong> Il est formellement interdit de publier :</p>

        <ul>
            <li>
                <strong>toute information visant à signaler, localiser ou annoncer la présence de contrôleurs,
                d'agents de sécurité ou de tout agent chargé du contrôle des titres de transport</strong>,
                sous quelque forme que ce soit (note, photo, mot codé, abréviation, émoji, etc.).
                Un tel signalement est interdit par l'article L2242-10 du Code des transports et puni de
                deux mois d'emprisonnement et de 3 750 € d'amende ;
            </li>
            <li>tout contenu illicite, injurieux, diffamatoire, discriminatoire, haineux, menaçant ou constitutif de harcèlement ;</li>
            <li>toute photo montrant des personnes identifiables, des plaques d'immatriculation, ou prise ou diffusée sans droit ;</li>
            <li>toute fausse information volontaire, tout signalement répétitif, abusif ou sans lien avec le transport ;</li>
            <li>toute donnée personnelle concernant un tiers ;</li>
            <li>toute publicité ou contenu commercial.</li>
        </ul>

        <p>
            <strong>Filtrage automatique.</strong> L'application bloque automatiquement certains termes.
            Ce filtrage n'est pas infaillible et ne vous dégage pas de votre responsabilité.
        </p>

        <p>
            <strong>Responsabilité de l'utilisateur.</strong> Vous êtes seul responsable des contenus que
            vous publiez. Vous garantissez disposer de tous les droits nécessaires sur ces contenus.
        </p>

        <p>
            <strong>Fiabilité.</strong> Les signalements sont déclaratifs. Ils ne sont vérifiés ni par
            Becab Development, ni par les opérateurs de transport, peuvent être inexacts ou périmés et ne
            constituent pas une information officielle.
        </p>

        <p>
            <strong>Sanctions.</strong> Becab Development peut supprimer sans préavis tout contenu non conforme,
            suspendre ou supprimer le compte de son auteur, et signaler les faits aux autorités compétentes.
        </p>

        <h3>12 ter. Modération et signalement d'un contenu illicite</h3>

        <p>
            Becab Development agit en qualité d'hébergeur des signalements publiés par les utilisateurs.
            Becab Development n'exerce pas de surveillance générale des contenus, mais retire promptement
            tout contenu manifestement illicite dont elle a connaissance.
        </p>

        <p>
            Toute personne peut notifier un contenu qu'elle estime illicite ou contraire aux présentes CGU,
            depuis le bouton « Signaler un abus » présent sur chaque signalement ou par e-mail à
            <a href="mailto:bechir.abidi06@gmail.com">bechir.abidi06@gmail.com</a>, en précisant :
        </p>

        <ul>
            <li>les raisons pour lesquelles le contenu est considéré comme illicite ou non conforme ;</li>
            <li>l'emplacement exact du contenu (type, lieu, date et heure du signalement) ;</li>
            <li>son nom et son adresse e-mail (sauf exceptions prévues par la loi) ;</li>
            <li>une déclaration de bonne foi.</li>
        </ul>

        <p>
            Becab Development accuse réception de la notification et statue dans les meilleurs délais.
            Lorsqu'un contenu est retiré ou qu'un compte est restreint, l'auteur en est informé avec les
            motifs de la décision et peut la contester par e-mail à l'adresse ci-dessus.
            Toute notification abusive ou de mauvaise foi peut entraîner des sanctions.
        </p>

        <h3>13. Propriété intellectuelle</h3>

        <p>
            Les éléments propres à My Bus Finder, notamment son interface, son design,
            ses textes, son code, ses fonctionnalités, son identité visuelle et son
            organisation, sont protégés par les règles applicables en matière de propriété
            intellectuelle.
        </p>

        <p>
            Vous conservez vos droits sur les contenus (notes, photos) que vous publiez. En les publiant,
            vous accordez à Becab Development, à titre gratuit et non exclusif, le droit de les héberger,
            reproduire et afficher dans My Bus Finder, pour la seule durée de leur publication.
        </p>

        <p>
            Sauf indication contraire, ces éléments appartiennent à Becab Development ou
            sont utilisés avec les autorisations nécessaires.
        </p>

        <p>
            Toute reproduction, modification, distribution ou exploitation non autorisée
            des éléments propres à My Bus Finder peut être interdite par la législation
            applicable.
        </p>

        <p>
            Les marques, noms, logos et données appartenant à des réseaux de transport ou
            à d'autres tiers restent la propriété de leurs titulaires respectifs.
        </p>

        <h3>14. Disponibilité et évolution du service</h3>

        <p>
            Becab Development s'efforce d'assurer le bon fonctionnement et la disponibilité
            de My Bus Finder.
        </p>

        <p>
            Toutefois, le service peut être temporairement indisponible notamment en cas :
        </p>

        <ul>
            <li>de maintenance ;</li>
            <li>de mise à jour ;</li>
            <li>de problème technique ;</li>
            <li>de problème chez un fournisseur tiers, notamment Firebase ;</li>
            <li>d'indisponibilité des données de transport ;</li>
            <li>d'un incident de sécurité ;</li>
            <li>de force majeure.</li>
        </ul>

        <p>
            Becab Development se réserve le droit de modifier, ajouter, supprimer ou
            faire évoluer tout ou partie des fonctionnalités de My Bus Finder, y compris
            celles liées au compte BecabConnect.
        </p>

        <h3>15. Sécurité</h3>

        <p>
            Becab Development met en œuvre des mesures techniques et organisationnelles
            raisonnables afin de contribuer à la sécurité du service et de votre compte
            BecabConnect, notamment via les mécanismes de sécurité fournis par Firebase.
        </p>

        <p>
            Toutefois, aucun système informatique ou service accessible via Internet ne
            peut garantir une sécurité absolue.
        </p>

        <h3>16. Liens et services externes</h3>

        <p>
            My Bus Finder peut contenir des liens ou références vers des sites, services
            ou contenus exploités par des tiers.
        </p>

        <p>
            Becab Development ne contrôle pas nécessairement ces services externes et ne
            peut être tenu responsable de leur contenu, de leur disponibilité ou de leurs
            pratiques en matière de confidentialité.
        </p>

        <h3>17. Modification des présentes conditions</h3>

        <p>
            Les présentes Conditions Générales d'Utilisation peuvent être modifiées afin
            de prendre en compte notamment :
        </p>

        <ul>
            <li>une évolution de My Bus Finder ;</li>
            <li>l'ajout de nouvelles fonctionnalités ;</li>
            <li>une évolution du compte BecabConnect ou des services associés ;</li>
            <li>la mise en place de publicités ;</li>
            <li>une évolution technique ;</li>
            <li>une évolution légale ou réglementaire.</li>
        </ul>

        <p>
            En cas de modification importante, une information appropriée pourra être
            affichée dans l'application.
        </p>

        <p>
            La version applicable des présentes CGU est celle disponible au moment de
            l'utilisation du service.
        </p>

        <h3>18. Droit applicable</h3>

        <p>
            Les présentes Conditions Générales d'Utilisation sont soumises au droit
            français.
        </p>

        <p>
            Si vous êtes un consommateur résidant dans un autre État membre de l'Union
            européenne, vous conservez le bénéfice des dispositions impératives qui
            pourraient être applicables dans votre pays de résidence.
        </p>

        <h3>19. Contact</h3>

        <p>
            Pour toute question concernant My Bus Finder, votre compte BecabConnect ou les
            présentes Conditions Générales d'Utilisation, vous pouvez contacter :
        </p>

        <p>
            <strong>Becab Development</strong><br>
            Mohamed el Bechir ABIDI<br>
            Email :
            <a href="mailto:bechir.abidi06@gmail.com">bechir.abidi06@gmail.com</a>
        </p>

        <h3>20. Acceptation des conditions</h3>

        <p>
            En utilisant My Bus Finder, vous reconnaissez avoir pris connaissance des
            présentes Conditions Générales d'Utilisation et acceptez de les respecter,
            ainsi que de créer un compte BecabConnect conformément à l'article 11.
            Toute violation de ces conditions peut entraîner la suspension ou l'interruption de l'accès au service, ainsi que des poursuites judiciaires en dernier recours.
        </p>

        <p>
            Si vous n'acceptez pas ces conditions, veuillez ne pas utiliser le service et <a href="https://www.google.com">cliquez ici</a> pour accéder à un moteur de recherche pour quitter le service.
        </p>

        <p> Map data from OSM contributors, licensed under ODbL.</p>
        <p>© 2026 Becab Development. All rights reserved.</p>

        </div>
    </section>
    `;

    
  var stepAuth = `
    <section class="mbf-step" data-step="2">
      <div class="mbf-auth">

        <div class="mbf-auth-logo">
          <img src="src/becabconnect.png" alt="My Bus Finder" id="mbf-auth-logo-img">
        </div>

        <div class="mbf-auth-tabs" id="mbf-auth-tabs">
          <button type="button" class="mbf-auth-tab is-active" data-tab="login">Connexion</button>
          <button type="button" class="mbf-auth-tab" data-tab="signup">Inscription</button>
        </div>

        <!-- Panneau : email / mot de passe / Google (+ champs d'inscription) -->
        <div class="mbf-auth-panel is-active" data-panel="credentials">

          <div class="mbf-auth-signup-fields" id="mbf-signup-fields">
            <label>Prénom
              <input type="text" id="mbf-signup-firstname" autocomplete="given-name">
            </label>
            <label>Nom
              <input type="text" id="mbf-signup-lastname" autocomplete="family-name">
            </label>
            <label>Date de naissance
              <input type="date" id="mbf-signup-birthdate" autocomplete="bday">
            </label>
          </div>

          <button type="button" class="mbf-btn mbf-btn-google" id="mbf-btn-google">
            <svg viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.9 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l5.7-5.7C34.6 6.1 29.6 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.4-.4-3.5z"/>
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.9 19 13 24 13c3.1 0 5.8 1.1 8 3l5.7-5.7C34.6 6.1 29.6 4 24 4 16.3 4 9.6 8.3 6.3 14.7z"/>
              <path fill="#4CAF50" d="M24 44c5.5 0 10.4-1.9 14.2-5.1l-6.5-5.5C29.6 35.4 26.9 36 24 36c-5.3 0-9.7-3.1-11.3-7.5l-6.6 5.1C9.5 39.6 16.2 44 24 44z"/>
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.2-4.2 5.6l6.5 5.5C41.5 36 44 30.4 44 24c0-1.2-.1-2.4-.4-3.5z"/>
            </svg>
            Continuer avec Google
          </button>

          <div class="mbf-auth-divider"><span>ou</span></div>

          <label>Email
            <input type="email" id="mbf-auth-email" autocomplete="email" placeholder="citarogc2@exemple.com">
          </label>
          <label>Mot de passe
            <input type="password" id="mbf-auth-password" autocomplete="current-password" placeholder="••••••••••">
          </label>

          <p class="mbf-auth-error" id="mbf-auth-error" aria-live="polite"></p>

          <button type="button" class="mbf-btn mbf-btn-primary mbf-auth-submit" id="mbf-auth-submit">Se connecter</button>
        </div>

        <div class="mbf-auth-panel" data-panel="profile">
          <p class="mbf-auth-hint">Encore une petite étape : dites-nous en un peu plus sur vous.</p>

          <label>Prénom
            <input type="text" id="mbf-profile-firstname" autocomplete="given-name">
          </label>
          <label>Nom
            <input type="text" id="mbf-profile-lastname" autocomplete="family-name">
          </label>
          <label>Date de naissance
            <input type="date" id="mbf-profile-birthdate" autocomplete="bday">
          </label>

          <p class="mbf-auth-error" id="mbf-profile-error" aria-live="polite"></p>

          <button type="button" class="mbf-btn mbf-btn-primary" id="mbf-btn-profile-submit">Continuer</button>
        </div>

        <div class="mbf-auth-panel" data-panel="verify">
          <p class="mbf-auth-hint">
            Un email de confirmation a été envoyé à <strong id="mbf-verify-email"></strong>.
            Cliquez sur le bouton "C'est bien moi", puis revenez ici ;)
          </p>

          <p class="mbf-auth-error" id="mbf-verify-error" aria-live="polite"></p>

          <button type="button" class="mbf-btn mbf-btn-primary" id="mbf-btn-verify-check">J'ai vérifié mon adresse</button>
          <button type="button" class="mbf-btn mbf-btn-ghost" id="mbf-btn-verify-resend">Renvoyer l'email</button>
        </div>

      </div>
    </section>
  `;

    var stepDonate = `
    <section class="mbf-step" data-step="3">
        <div class="mbf-thanks">
        <h2>☕ Un petit café pour faire avancer My Bus Finder</h2>
        <p>My Bus Finder est un projet indépendant, développé par un étudiant en développement informatique sur mon temps libre pour vous aider à trouver votre bus ou votre tram, sans prise de tête.</p>
        <p>Derrière l'application, il y a du temps de développement, des serveurs et beaucoup d'envie de continuer à l'améliorer. Si vous utilisez My Bus Finder et que vous souhaitez donner un petit coup de pouce au projet, vous pouvez m'offrir un café. ❤️</p>
        <p>Votre soutien contribue directement à <strong>financer les serveurs et le développement</strong> de nouvelles fonctionnalités.</p>
        <p><strong>Évidemment, rien n'est obligatoire :</strong> My Bus Finder restera gratuit et accessible à tous, mais votre soutien est grandement apprécié et permettra de garantir le fonctionnement de l'application sur le long terme. ❤️</p>
        <p>Vous pourrez toujours le faire plus tard si vous le souhaitez, en cliquant sur le coeur dans le menu.</p>
        </div>
    </section>
    `;

  var footerWelcome = `
    <div class="mbf-footer is-active" data-footer="0">
      <button class="mbf-btn mbf-btn-primary" id="mbf-btn-next" type="button">Suivant</button>
    </div>
  `;

  var footerTerms = `
    <div class="mbf-footer" data-footer="1">
      <button class="mbf-btn mbf-btn-ghost" id="mbf-btn-back" type="button">Retour</button>
      <button class="mbf-btn mbf-btn-primary" id="mbf-btn-accept" type="button">Accepter</button>
    </div>
  `;

  var footerAuth = `
    <div class="mbf-footer" data-footer="2">
      <button class="mbf-btn mbf-btn-link" id="mbf-btn-forgot-password" type="button">Mot de passe oublié ?</button>
      <button class="mbf-btn mbf-btn-ghost" id="mbf-btn-auth-back" type="button">Retour</button>
    </div>
  `;

  var footerDonate = `
    <div class="mbf-footer" data-footer="3">
      <button class="mbf-btn mbf-btn-ghost" id="mbf-btn-skip" type="button">Plus tard</button>
      <button class="mbf-btn mbf-btn-coffee" id="mbf-btn-donate" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 9h13v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"></path>
          <path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"></path>
          <path d="M8 2c0 1-1 1-1 2s1 1 1 2"></path>
          <path d="M12 2c0 1-1 1-1 2s1 1 1 2"></path>
        </svg>
        Faire un don
      </button>
    </div>
  `;

  var HTML = `
    <div id="${OVERLAY_ID}" role="dialog" aria-modal="true" aria-labelledby="mbf-header-title">
      <div class="mbf-card">

        <div class="mbf-progress" aria-hidden="true">
          <span class="mbf-dot is-active" data-dot="0"></span>
          <span class="mbf-dot" data-dot="1"></span>
          <span class="mbf-dot" data-dot="2"></span>
          <span class="mbf-dot" data-dot="3"></span>
        </div>

        <div class="mbf-header">
          <span class="mbf-header-icon" id="mbf-header-icon">${HEADER_ICONS[0]}</span>
          <span class="mbf-header-title" id="mbf-header-title">Bienvenue</span>
        </div>

        <div class="mbf-body" id="mbf-body">
          ${stepWelcome}
          ${stepTerms}
          ${stepAuth}
          ${stepDonate}
        </div>

        <div class="mbf-footer-wrap">
          ${footerWelcome}
          ${footerTerms}
          ${footerAuth}
          ${footerDonate}
        </div>

      </div>
    </div>
  `;

  var els = {};
  var current = 0;
  var isInjected = false;

  // etat de l'écran d'auth
  var authMode = "login"; 

  var isLoggedIn = false;

  var WELCOME_TEXTS = {
    new: {
      header: "My Bus Finder 4.1.1",
      title: "Le bus arrive à quelle heure ?",
      text: "Cette question, vous ne la poserez même plus. My Bus Finder redéfinit la façon dont vous naviguez avec les transports en commun. Plus simple, plus rapide, plus efficace."
    },
    updated: {
      header: "My Bus Finder 4.1.1",
      title: "Bienvenue sur My Bus Finder 4.1.1 !",
      text: "Nous avons implémenté de nouveaux réseaux comprenants Marseille entre-autres, et optimisé les performances. Nous espérons que vous apprécierez cette mise à jour !"
    }
  };

  /* =====================================================================
   *  Intro cinématique de premier démarrage
   *  ---------------------------------------------------------------
   *  - Horloge principale : position de lecture de launch.mp3 ; repli sur
   *    performance.now() si la lecture est impossible (autoplay refusé,
   *    fichier absent, erreur de décodage). La timeline visuelle ne démarre
   *    qu'une fois la lecture réellement engagée (événement « playing »).
   *  - Tous les visuels sont des fonctions pures du temps t (secondes) :
   *    pas de setTimeout en cascade, et la séquence reste synchronisée
   *    même si le rendu ralentit. Le mode debug (?intro=debug) affiche un
   *    HUD, journalise le diagnostic audio et permet de naviguer dans le temps
   *    (espace, flèches ; MyBusFinderWelcome.intro.play({ debug: true })).
   *  - Les composants d'interface mis en scène (marqueurs véhicules, fiche
   *    véhicule, bottom sheet) sont les vrais composants de l'application :
   *    même balisage (cloné ou reproduit à l'identique), mêmes feuilles de
   *    style (style.css, leaflet.css, icônes Tabler) chargées dans un Shadow
   *    DOM pour isoler identifiants, styles et événements du reste de la page.
   *    Les générateurs de l'application sont réutilisés quand ils sont purs et
   *    disponibles (vehicleIcon, getVehicleOptionsBadges, createDeparturePill,
   *    TextColorUtils) ; sinon le même balisage est reproduit tel quel.
   *    Aucune requête GTFS/GTFS-RT/API : données de démonstration locales.
   *  - INTRO_CUES est la timeline centrale : chaque valeur est un instant
   *    (en secondes) mesuré sur le fichier audio réel. Modifiable à chaud via
   *    MyBusFinderWelcome.intro.cues.
   * ===================================================================== */
  var INTRO_ID = "mbf-intro";
  var INTRO_STYLE_ID = "mbf-intro-styles";
  var INTRO_FLAG = "mbfIntroSeen";
  var INTRO_AUDIO = "src/loading/launch.mp3";
  var INTRO_LOGO = "src/whitelogo.png";
  var INTRO_TABLER_CSS = "https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@2.47.0/tabler-icons.min.css";

  // Instants clés mesurés sur launch.mp3 (transitoires, impacts graves,
  // montée, point culminant à 10,437 s, accents à 11,807 s et 13,177 s,
  // chute à 13,75 s, silence à partir de 14,92 s). Grille rythmique : 0,3425 s.
  // Séquence 3 (fiche véhicule) : card → cardTitle → cardDir → pill1-4 (badges
  // de l'en-tête des arrêts) → stop1/stop2 (lignes d'arrêts).
  // Séquence 4 (bottom sheet, comme dans l'application : repliée = tuiles de
  // navigation, dépliée = titre, boutons, recherche, passages) : impact (la
  // feuille repliée glisse) → sheetTitle (tuiles) → tiles (dépliage : titre et
  // boutons) → search (barre de recherche) → dep1 (arrêt le plus proche, 1re
  // carte) → dep2 (cartes suivantes).
  var INTRO_CUES = {
    dot: 0.151, hit1: 0.313, pulse1: 0.662, pulse2: 1.010, pulse3: 1.347,
    streets: 1.521,
    r21: 2.043, r2: 2.554, rB: 3.065, r1: 3.413, r22: 3.924, r4: 4.272,
    v21: 5.294, v2: 5.468, vB: 5.817, v1: 6.165, v22: 6.327, v4: 6.676, v21b: 6.850, vB2: 6.502,
    clusterPeak: 7.012,
    card: 7.523, cardTitle: 7.866, cardDir: 8.208,
    pill1: 8.394, pill2: 8.551, pill3: 8.742, pill4: 8.894,
    stop1: 9.065, stop2: 9.236,
    impact: 9.404, sheetTitle: 9.590, tiles: 9.752, search: 9.927, dep1: 10.101, dep2: 10.263,
    peak: 10.437, converge: 10.612, gather: 11.122, pinRise: 11.471, pinLand: 11.807,
    wordMy: 12.156, wordBus: 12.330, wordFinder: 12.492, shine: 12.841,
    final: 13.177, blink1: 13.526, blink2: 13.700, drop: 13.75,
    handover: 14.45, end: 15.25
  };
  var INTRO_BEAT = 0.3425;
  var INTRO_BEAT_ORIGIN = 2.043;

  // Géométrie de src/whitelogo.png (1853 × 565) : zones des mots et du pin,
  // en pourcentage de la boîte du logo (mesurées sur les composantes du PNG).
  var INTRO_LOGO_RATIO = 565 / 1853;
  var INTRO_LOGO_PARTS = {
    pin: "polygon(48.84% 7.08%, 59.36% 7.08%, 59.36% 58.76%, 48.84% 58.76%)",
    my: "polygon(20.24% 24.78%, 37.24% 24.78%, 37.24% 60.71%, 20.24% 60.71%)",
    bus: "polygon(1.62% 41.59%, 12.95% 41.59%, 12.95% 60.71%, 37.78% 60.71%, 37.78% 92.39%, 1.62% 92.39%)",
    finder: "polygon(38.86% 38.94%, 48.84% 38.94%, 48.84% 59.29%, 65.57% 59.29%, 65.57% 38.94%, 98.76% 38.94%, 98.76% 92.92%, 38.86% 92.92%)"
  };
  var INTRO_PIN_DOT = { fx: 0.511, fy: 0.504 };

  // Couleurs du fond OpenStreetMap (tuiles raster « standard » affichées par
  // l'application). En thème sombre, le même filtre CSS que l'application
  // (modeSombre) est appliqué au calque des tuiles.
  var INTRO_OSM = {
    land: "#f2efe9", water: "#aad3df", park: "#c8facc", grass: "#cdebb0", building: "#d9d0c9", buildingLine: "#c5b8ae",
    residential: "#ffffff", residentialCasing: "#bbbbbb", tertiary: "#ffffff", tertiaryCasing: "#8f8f8f",
    secondary: "#f7fabf", secondaryCasing: "#9e9d5a", pedestrian: "#dddde8"
  };
  var INTRO_DARK_MAP_FILTER = "invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%)";
  // Styles que logic.js injecte dans <head> (hors style.css) : copiés dans le Shadow DOM
  // quand ils sont présents, sinon reproduits à l'identique (BottomSheet._injectFullscreenStyles,
  // _injectReportStyles — seules les règles utiles à la feuille repliée/dépliée).
  var INTRO_INJECTED_STYLES = {
    "bs-fullscreen-styles": `
      #bottom-sheet { transition: transform 0.6s cubic-bezier(0.25, 1.5, 0.5, 1), opacity 0.4s ease, filter 0.45s ease, background 0.5s ease, backdrop-filter 0.6s ease, -webkit-backdrop-filter 0.6s ease, max-height 0.6s cubic-bezier(0.25, 1.5, 0.5, 1), width 0.5s cubic-bezier(0.32, 0.72, 0, 1), max-width 0.5s cubic-bezier(0.32, 0.72, 0, 1), height 0.5s cubic-bezier(0.32, 0.72, 0, 1), left 0.5s cubic-bezier(0.32, 0.72, 0, 1), border-radius 0.45s ease; }
      #bottom-sheet:not(.bs-fullscreen) #bs-content { overflow: hidden !important; }
      #bottom-sheet:not(.bs-fullscreen) #bs-nearest-stop-scroll, #bottom-sheet:not(.bs-fullscreen) #bs-nearest-served-stop-scroll, #bottom-sheet:not(.bs-fullscreen) #bs-favorites-list, #bottom-sheet:not(.bs-fullscreen) #bs-search-results, #bottom-sheet:not(.bs-fullscreen) #bs-stop-view { max-height: 200px; overflow: hidden !important; position: relative; }
      #bottom-sheet:not(.bs-fullscreen) .bs-icon-btn { transform: translateX(25px); opacity: 0; filter: blur(8px); pointer-events: none; transition: all cubic-bezier(0.25, 1.5, 0.5, 1) 0.45s; }
      #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-nearest-stop-scroll, #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-nearest-served-stop-scroll, #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-favorites-list, #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-search-results, #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-stop-view { -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 34px), transparent 100%); mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 34px), transparent 100%); }
    `,
    "rpt-styles": `
      #bs-report-section { margin: 0 36px 0px; }
      .rpt-open-btn { width: 100%; display: flex; gap: 12px; padding: 11px 14px; border: 1px solid rgba(255,255,255,0.16); border-radius: 18px; background: rgba(255,255,255,0.1); color: #fff; font-family: 'League Spartan', sans-serif; font-size: 16px; font-weight: 600; cursor: pointer; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s ease; margin-left: 2px; margin-right: auto; }
      .rpt-open-btn small { display: block; font-size: 11px; font-weight: 400; opacity: 0.6; margin-top: 1px; }
    `
  };
  var INTRO_REPORT_HTML = '<div id="bs-report-section"><button type="button" class="rpt-open-btn ripple-container" id="bs-report-btn" tabindex="-1">' +
    '<span style="flex:1; text-align:left;">__LABEL__<small>__SUB__</small></span>' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg></button></div>';

  var INTRO_CSS = `
    #${INTRO_ID} {
      position: fixed; inset: 0; z-index: 1000000; overflow: hidden;
      background: transparent; color: #fff;
      font-family: "League Spartan", sans-serif;
      -webkit-user-select: none; user-select: none; touch-action: none;
      -webkit-tap-highlight-color: transparent;
    }
    #${INTRO_ID}[data-theme="light"] { color: #2d232e; }
    #${INTRO_ID} * { box-sizing: border-box; }
    #${INTRO_ID}.mbf-intro-fade { transition: opacity 0.45s ease; opacity: 0; }
    #${INTRO_ID} .mbf-intro-bg {
      position: absolute; inset: 0; background-color: #0b1220;
      background-image: radial-gradient(120% 90% at 50% 42%, #182238 0%, #0b1220 70%);
    }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-bg {
      background-color: #f8f8f8;
      background-image: radial-gradient(120% 90% at 50% 42%, #ffffff 0%, #ebeae7 75%);
    }
    #${INTRO_ID} .mbf-intro-glow {
      position: absolute; inset: 0; opacity: 0; pointer-events: none;
      background: radial-gradient(55% 42% at 50% 47%, rgba(117, 5, 80, 0.42), transparent 70%);
    }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-glow {
      background: radial-gradient(55% 42% at 50% 47%, rgba(117, 5, 80, 0.14), transparent 70%);
    }
    #${INTRO_ID} .mbf-intro-veil { position: absolute; inset: 0; background: #fff; opacity: 0; pointer-events: none; }
    #${INTRO_ID} .mbf-intro-stage { position: absolute; inset: 0; }
    #${INTRO_ID} .mbf-intro-stage.mbf-intro-out { transition: opacity 0.25s ease; opacity: 0 !important; }
    #${INTRO_ID} .mbf-intro-map {
      position: absolute; inset: 0; transform-origin: 50% 62%; will-change: transform;
    }
    #${INTRO_ID} .mbf-intro-map canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    #${INTRO_ID}[data-theme="dark"] .mbf-intro-tiles { filter: ${INTRO_DARK_MAP_FILTER}; }
    #${INTRO_ID} .mbf-intro-ui { position: absolute; inset: 0; pointer-events: none; }
    #${INTRO_ID} .mbf-intro-flash {
      position: absolute; inset: 0; opacity: 0; pointer-events: none;
      background: radial-gradient(50% 50% at 50% 50%, rgba(255, 255, 255, 0.85), transparent 72%);
    }
    #${INTRO_ID} .mbf-intro-ring {
      position: absolute; left: 0; top: 0; width: 40px; height: 40px; border-radius: 50%;
      border: 2px solid rgba(74, 144, 226, 0.75); opacity: 0; pointer-events: none;
      will-change: transform, opacity;
    }

    /* ---- Logo ---- */
    #${INTRO_ID} .mbf-intro-logo { position: absolute; left: 0; top: 0; will-change: transform, opacity; pointer-events: none; }
    #${INTRO_ID} .mbf-intro-logo-part {
      position: absolute; inset: 0; opacity: 0;
      background: url("${INTRO_LOGO}") center / 100% 100% no-repeat;
      will-change: transform, opacity, filter;
    }
    #${INTRO_ID} .mbf-intro-shine {
      position: absolute; inset: 0; opacity: 0; pointer-events: none;
      -webkit-mask: url("${INTRO_LOGO}") center / 100% 100% no-repeat; mask: url("${INTRO_LOGO}") center / 100% 100% no-repeat;
      background: linear-gradient(100deg, transparent 38%, rgba(255, 255, 255, 0.75) 50%, transparent 62%);
      background-size: 260% 100%; background-repeat: no-repeat;
    }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-shine {
      background: linear-gradient(100deg, transparent 38%, rgba(255, 255, 255, 0.5) 50%, transparent 62%);
      background-size: 260% 100%; background-repeat: no-repeat;
    }

    /* ---- écran d'accueil avant l'animation : « Bienvenue sur » + logo + « C'est parti » ----
       Même espace physique que l'intro (fond identique) ; le bouton fournit le geste utilisateur
       qui autorise la musique, puis la timeline démarre pendant que l'écran se fond. */
    #${INTRO_ID} .mbf-intro-gate {
      position: absolute; inset: 0; z-index: 4; display: flex; align-items: center; justify-content: center;
      padding: 24px calc(24px + env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) calc(24px + env(safe-area-inset-left, 0px));
      opacity: 0; transition: opacity 0.42s cubic-bezier(0.4, 0, 0.6, 1);
    }
    #${INTRO_ID} .mbf-intro-gate.is-on { opacity: 1; }
    #${INTRO_ID} .mbf-intro-gate.is-leaving { opacity: 0; pointer-events: none; }
    #${INTRO_ID} .mbf-intro-gate[hidden] { display: none; }
    #${INTRO_ID} .mbf-intro-gate-in {
      display: flex; flex-direction: column; align-items: center; text-align: center;
      transform: translateY(0) scale(1); transition: transform 0.45s cubic-bezier(0.4, 0, 0.6, 1);
    }
    #${INTRO_ID} .mbf-intro-gate.is-leaving .mbf-intro-gate-in { transform: translateY(-10px) scale(0.965); }
    #${INTRO_ID} .mbf-intro-gate-kicker {
      margin: 0 0 clamp(10px, 2.2vh, 20px); font-size: clamp(19px, 2.6vh, 24px); font-weight: 500; line-height: 1.2;
      letter-spacing: 0.02em; opacity: 0.78;
    }
    #${INTRO_ID} .mbf-intro-gate-logo {
      width: min(76vw, 420px); aspect-ratio: 1853 / 565;
      background: url("${INTRO_LOGO}") center / 100% 100% no-repeat;
    }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-gate-logo { filter: invert(1); }
    #${INTRO_ID} .mbf-intro-go {
      margin: clamp(26px, 5vh, 44px) 0 0; padding: 0 34px; height: 52px; border: 0; border-radius: 999px; cursor: pointer;
      -webkit-appearance: none; appearance: none; outline: none; font: inherit; font-size: 17px; font-weight: 600; letter-spacing: 0.01em;
      color: #fff; background: #750550;
      box-shadow: 0 12px 30px rgba(117, 5, 80, 0.35), 0 2px 6px rgba(0, 0, 0, 0.18);
      transition: transform 0.28s cubic-bezier(0.22, 1.18, 0.36, 1), background-color 0.25s ease, box-shadow 0.25s ease;
    }
    #${INTRO_ID} .mbf-intro-go:hover { background: #860a5e; }
    #${INTRO_ID} .mbf-intro-go:active { transform: scale(0.96); box-shadow: 0 6px 16px rgba(117, 5, 80, 0.3); }
    #${INTRO_ID} .mbf-intro-go:focus-visible { box-shadow: 0 12px 30px rgba(117, 5, 80, 0.35), 0 0 0 3px rgba(255, 255, 255, 0.6), 0 0 0 6px rgba(117, 5, 80, 0.55); }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-go { box-shadow: 0 12px 30px rgba(117, 5, 80, 0.26), 0 2px 6px rgba(45, 35, 46, 0.1); }
    /* entrées : chaque élément arrive à ressort, en chevauchement (kicker, logo, bouton) */
    #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-gate-kicker { animation: mbf-intro-gate-in 0.8s cubic-bezier(0.22, 1.12, 0.36, 1) 0.08s backwards; }
    #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-gate-logo { animation: mbf-intro-gate-logo 0.95s cubic-bezier(0.22, 1.12, 0.36, 1) 0.18s backwards; }
    #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-go { animation: mbf-intro-gate-in 0.8s cubic-bezier(0.22, 1.12, 0.36, 1) 0.42s backwards; }
    @keyframes mbf-intro-gate-in { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes mbf-intro-gate-logo { from { opacity: 0; transform: translateY(18px) scale(0.94); filter: blur(6px); } 60% { filter: blur(0); } to { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); } }
    #${INTRO_ID}[data-theme="light"] .mbf-intro-gate.is-on .mbf-intro-gate-logo { animation-name: mbf-intro-gate-logo-light; }
    @keyframes mbf-intro-gate-logo-light { from { opacity: 0; transform: translateY(18px) scale(0.94); filter: invert(1) blur(6px); } 60% { filter: invert(1) blur(0); } to { opacity: 1; transform: translateY(0) scale(1); filter: invert(1) blur(0); } }
    @media (orientation: landscape) and (max-height: 500px) {
      #${INTRO_ID} .mbf-intro-gate-logo { width: min(38vw, 360px); }
      #${INTRO_ID} .mbf-intro-go { margin-top: 18px; height: 46px; font-size: 16px; }
      #${INTRO_ID} .mbf-intro-gate-kicker { margin-bottom: 8px; }
    }
    @media (prefers-reduced-motion: reduce) {
      #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-gate-kicker,
      #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-gate-logo,
      #${INTRO_ID} .mbf-intro-gate.is-on .mbf-intro-go { animation: mbf-intro-gate-fade 0.5s ease backwards; }
      #${INTRO_ID} .mbf-intro-gate-in, #${INTRO_ID} .mbf-intro-gate.is-leaving .mbf-intro-gate-in { transform: none; }
    }
    @keyframes mbf-intro-gate-fade { from { opacity: 0; } to { opacity: 1; } }

    /* ---- HUD de développement ---- */
    #${INTRO_ID} .mbf-intro-hud {
      position: absolute; z-index: 5; left: calc(10px + env(safe-area-inset-left, 0px)); bottom: calc(10px + env(safe-area-inset-bottom, 0px));
      font: 11px/1.5 ui-monospace, Menlo, Consolas, monospace; color: #fff; background: rgba(0, 0, 0, 0.7);
      padding: 8px 10px; border-radius: 8px; white-space: pre; pointer-events: none; max-width: 70vw;
    }
    #${INTRO_ID} .mbf-intro-hud[hidden] { display: none; }
  `;

  // Feuille de style interne du Shadow DOM : uniquement le positionnement des
  // composants mis en scène. Leur apparence vient de style.css / leaflet.css.
  var INTRO_UI_CSS = `
    :host { position: absolute; inset: 0; pointer-events: none; }
    .mbf-intro-markers { position: absolute; inset: 0; transform-origin: 50% 62%; will-change: transform; }
    /* conteneur Leaflet (classes de la carte réelle) : typographie et règles « .leaflet-container … »
       de leaflet.css / style.css s'appliquent aux marqueurs et au popup ; fond et curseur neutralisés */
    .mbf-intro-markers.leaflet-container { background: transparent; cursor: default; color: #333; /* couleur héritée de body (style.css) par la carte réelle */ }
    .mbf-intro-markers .leaflet-marker-icon { will-change: transform; visibility: hidden; }
    .mbf-intro-markers *, .mbf-intro-popup-pane *, .mbf-intro-sheet-slot * { pointer-events: none !important; }
    .mbf-intro-markers .leaflet-pane { position: absolute; left: 0; top: 0; width: 0; height: 0; }
    .mbf-intro-popup { visibility: hidden; will-change: transform, opacity; transform-origin: 50% 100%; }
    /* ouverture/fermeture pilotées dans le temps (ressort, seekable) : transitions CSS neutralisées */
    .mbf-intro-popup .leaflet-popup-content-wrapper, .mbf-intro-popup .leaflet-popup-tip { transition: none !important; }
    .mbf-intro-sheet-slot { position: absolute; inset: 0; visibility: hidden; will-change: transform, opacity, filter; }
    [data-in] { will-change: transform, opacity; }
  `;

  // Données de démonstration locales et déterministes (aucun flux réseau).
  // Couleurs : lignes Palm Bus (Cannes), telles que publiées dans le GTFS.
  var INTRO_LINES = {
    "21": { color: "#ff4338" },
    "2": { color: "#3fb5e8" },
    "B": { color: "#0277bd" },
    "1": { color: "#4eae32" },
    "22": { color: "#fbba00" },
    "4": { color: "#783cbd" }
  };
  var INTRO_NETWORK = "Palm Bus";
  var INTRO_HUB_STOP = "Gare SNCF de Cannes";
  var INTRO_ROUTES = [
    { id: "21", cue: "r21", points: [[-640, 140], [-300, 140], [-300, 20], [0, 20], [260, 20], [260, -180], [560, -180], [640, -340]],
      stops: [[0.06, "Bocca Centre"], [0.22, "Commandant Vidal"], [0.45, INTRO_HUB_STOP, true, true], [0.64, "Pont des Gabres"], [0.82, "Zamenhof"], [1, "Hôtel de Ville - Pantiero", true]] },
    { id: "2", cue: "r2", points: [[-560, -420], [-200, -420], [-200, -120], [-60, -120], [0, 20], [0, 240], [320, 240], [560, 400]],
      stops: [[0.08, "Rocheville"], [0.3, "Le Cannet Mairie"], [0.72, "Rue des Serbes", true], [1, "Palm Beach"]] },
    { id: "B", cue: "rB", points: [[620, -460], [380, -460], [380, -120], [120, -120], [0, 20], [-140, 200], [-140, 420], [-540, 420]],
      stops: [[0.05, "Les Broussailles"], [0.3, "Carnot"], [0.74, "Croisette", true], [0.97, "Pointe Croisette"]] },
    { id: "1", cue: "r1", points: [[-660, -200], [-440, -200], [-440, 320], [200, 320], [420, 320], [420, 120], [700, 120]],
      stops: [[0.12, "République"], [0.5, "Blanchisserie", true], [0.86, "Font de Veyre"]] },
    { id: "22", cue: "r22", points: [[-700, -20], [-520, -20], [-520, -300], [-80, -300], [-80, -560], [240, -560], [240, -720]],
      stops: [[0.2, "Pégomas"], [0.55, "Ranguin"], [0.9, "Mouans-Sartoux"]] },
    { id: "4", cue: "r4", points: [[-120, -720], [-120, -440], [60, -440], [60, -260], [300, -260], [300, -60], [520, -60], [700, -60]],
      stops: [[0.15, "Vallauris"], [0.52, "Super Cannes"], [0.9, "Penh Chaï"]] }
  ];
  var INTRO_VEHICLES = [
    { id: "hero", route: "21", dir: 1, cue: "v21", start: 0.22, meet: "clusterPeak", speeds: [[0, 1], [7.05, 0.22], [9.404, 0.5]] },
    { id: "v2", route: "2", dir: 1, cue: "v2", meet: "clusterPeak", speed: 210 },
    { id: "vB", route: "B", dir: 1, cue: "vB", meet: "clusterPeak", speed: 235 },
    { id: "v1", route: "1", dir: 1, cue: "v1", start: 0.1, speed: 150 },
    { id: "v22", route: "22", dir: -1, cue: "v22", start: 0.82, speed: 160 },
    { id: "vB2", route: "B", dir: -1, cue: "vB2", start: 0.9, speed: 170 },
    { id: "v4", route: "4", dir: 1, cue: "v4", start: 0.12, speed: 175 },
    { id: "v21b", route: "21", dir: -1, cue: "v21b", start: 0.96, speed: 185 }
  ];
  // Fiche véhicule de démonstration (véhicule « hero », ligne 21).
  var INTRO_DEMO_VEHICLE = {
    parc: "056", line: "21", destination: "Hôtel de Ville - Pantiero",
    model: { name: "Iveco Urbanway 12", params: { isElectric: false, isHybrid: true, isGnv: false, isUsbPlugs: true, isAirConditioned: true, isHeatingUnit: false } },
    // [nom d'arrêt, libellé de temps, temps réel ?, repère, décalage, correspondances]
    stops: [
      [INTRO_HUB_STOP, "imminent", true, "stop1", 0, ["B", "2", "22", "1", "4"]],
      ["Pont des Gabres", "4 min", true, "stop2", 0],
      ["Zamenhof", "7 min", false, "stop2", 0.1],
      ["Hôtel de Ville - Pantiero", "11 min", true, "stop2", 0.2]
    ]
  };
  // Passages à l'arrêt le plus proche (bottom sheet) : [ligne, destination, repère, décalage, passages]
  // passage = [minutes, temps réel ?]
  var INTRO_DEMO_DEPARTURES = {
    stop: INTRO_HUB_STOP, distance: "120 m",
    cards: [
      ["21", "Hôtel de Ville - Pantiero", "dep1", 0.08, [[0, true], [6, true], [14, false]]],
      ["B", "Mouans Sartoux Centre", "dep2", 0, [[3, true], [11, true], [21, false]]],
      ["2", "Perier - Les Bastides", "dep2", 0.06, [[5, true], [15, false]]]
    ]
  };

  var INTRO_HTML = `
    <div id="${INTRO_ID}" role="dialog" aria-modal="true" aria-label="Introduction My Bus Finder">
      <div class="mbf-intro-bg"></div>
      <div class="mbf-intro-glow"></div>
      <div class="mbf-intro-veil" aria-hidden="true"></div>
      <div class="mbf-intro-stage" aria-hidden="true">
        <div class="mbf-intro-map">
          <canvas class="mbf-intro-tiles"></canvas>
          <canvas class="mbf-intro-overlay"></canvas>
        </div>
        <div class="mbf-intro-ui"></div>
      </div>
      <div class="mbf-intro-logo" aria-hidden="true">
        <div class="mbf-intro-logo-part" data-part="pin"></div>
        <div class="mbf-intro-logo-part" data-part="my"></div>
        <div class="mbf-intro-logo-part" data-part="bus"></div>
        <div class="mbf-intro-logo-part" data-part="finder"></div>
        <div class="mbf-intro-shine"></div>
      </div>
      <div class="mbf-intro-flash" aria-hidden="true"></div>
      <div class="mbf-intro-ring" aria-hidden="true"></div>
      <div class="mbf-intro-ring" aria-hidden="true"></div>
      <div class="mbf-intro-ring" aria-hidden="true"></div>
      <div class="mbf-intro-gate" hidden>
        <div class="mbf-intro-gate-in">
          <p class="mbf-intro-gate-kicker">Bienvenue sur</p>
          <div class="mbf-intro-gate-logo" role="img" aria-label="My Bus Finder"></div>
          <button type="button" class="mbf-intro-go">C'est parti</button>
        </div>
      </div>
      <div class="mbf-intro-hud" hidden></div>
    </div>
  `;

  // Balisage du bottom sheet, identique à app/index.html (#bottom-sheet). Il
  // n'est utilisé que si le vrai élément n'est pas dans la page : dans
  // l'application, le vrai #bottom-sheet est cloné.
  var INTRO_SHEET_HTML = `
    <div id="bottom-sheet" class="bs-collapsed">
      <div id="bs-handle-zone" class="bs-handle-zone">
        <button type="button" class="bs-handle-bar" aria-label="Panneau inférieur" aria-controls="bs-content" aria-expanded="false"></button>
        <div id="bs-handle-row">
          <div id="bs-handle-title">
            <div id="bs-title-main" style="font-size:24px; font-weight:500;">My Bus Finder</div>
            <div id="bs-network-name" hidden></div>
          </div>
          <div id="bs-handle-buttons" style="display:flex; gap:6px;">
            <button id="bs-settings-icon" class="bs-icon-btn" title="Paramètres" aria-label="Paramètres"><i class="ti ti-settings" aria-hidden="true"></i></button>
            <button id="bs-switch-network" class="bs-icon-btn" title="Mes réseaux" aria-label="Mes réseaux"><i class="ti ti-map-2" aria-hidden="true"></i></button>
            <button id="bs-donate-icon" class="bs-icon-btn-ignoreboutonsimportants" title="Faire un don" aria-label="Faire un don"><i class="ti ti-heart" aria-hidden="true"></i></button>
            <button id="bs-locateme" class="bs-icon-btn-ignoreboutonsimportants" title="Me localiser" aria-label="Me localiser"><i class="ti ti-map-pin" aria-hidden="true"></i></button>
            <button id="bs-refresh" class="bs-icon-btn-ignoreboutonsimportants" title="Actualiser" aria-label="Actualiser"><i class="ti ti-refresh" aria-hidden="true"></i></button>
          </div>
        </div>
      </div>
      <div id="bs-navigation">
        <button type="button" class="bs-tile"><img src="src/horloge.png" alt="" width="26" height="26"><span>Horaires</span></button>
        <button type="button" id="bs-network-lines" class="bs-tile"><img src="src/bus.png" alt="" width="26" height="26"><span>Véhicules en service</span></button>
        <button type="button" id="bs-service-alerts" class="bs-tile"><img src="src/newspaper.png" alt="" width="26" height="26"><span>Actualités</span></button>
        <button type="button" id="bs-network-settings" class="bs-tile"><img src="src/locate.png" alt="" width="26" height="26"><span>Réseaux</span></button>
      </div>
      <div id="bs-content">
        <div id="bs-search-wrapper">
          <div style="position:relative; display:flex; align-items:center; background:rgba(255,255,255,0.13); border-radius:100px; box-shadow:rgba(0,0,0,0.2) 0 2px 10px;">
            <i class="ti ti-search" aria-hidden="true" style="position:absolute; left:14px; pointer-events:none; opacity:0.6;" width="17" height="17"></i>
            <input id="bs-search-input" type="text" style="width:100%; padding:11px 38px 11px 42px; background:transparent; border:none; outline:none; font-size:14px; font-family:'League Spartan',sans-serif; border-radius:100px;" autocomplete="off" autocorrect="off" spellcheck="false" />
            <button id="bs-search-clear" style="position:absolute; right:8px; background:rgba(255,255,255,0.15); border:none; border-radius:50%; width:26px; height:26px; display:none; align-items:center; justify-content:center; cursor:pointer; font-size:14px; line-height:1;">✕</button>
          </div>
          <div id="bs-search-results" style="display:none; margin-top:8px; background:rgba(0,0,0,0.35); border-radius:14px; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); max-height:260px; overflow-y:auto; padding:8px;"></div>
        </div>
        <div id="bs-favorites-section" style="display:none; margin: 4px 37px 14px 37px;">
          <div id="bs-favorites-list" style="display:grid; gap:10px;"></div>
        </div>
      </div>
    </div>
  `;

  var Intro = (function () {
    var cues = INTRO_CUES;
    var devParam = null;
    try { devParam = new URLSearchParams(window.location.search).get("intro"); } catch (e) { }
    var devMode = devParam === "1" || devParam === "play" || devParam === "debug" || devParam === "reduced";
    var reduceMotionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    var playedThisSession = false;
    var audio = null;
    var audioReady = null;
    var audioLoadError = null;
    var unlockHandler = null;
    var unlockState = "none"; // none | granted | refused
    var active = null;
    var diagLog = [];

    // Véritable premier démarrage : ni préférence d'intro, ni version déjà
    // installée (buildversion), ni acceptation de CGU d'une version antérieure.
    var firstLaunch = (function () {
      try {
        if (window.localStorage.getItem(INTRO_FLAG)) return false;
        if (window.localStorage.getItem("buildversion")) return false;
        for (var i = 0; i < window.localStorage.length; i++) {
          if ((window.localStorage.key(i) || "").indexOf("termsconds") === 0) return false;
        }
        return true;
      } catch (e) { return false; }
    })();

    function shouldPlay() {
      return (devMode || firstLaunch) && !playedThisSession;
    }

    /* ---------- diagnostic audio ---------- */
    var MEDIA_ERRORS = { 1: "MEDIA_ERR_ABORTED", 2: "MEDIA_ERR_NETWORK", 3: "MEDIA_ERR_DECODE", 4: "MEDIA_ERR_SRC_NOT_SUPPORTED" };
    var READY = ["HAVE_NOTHING", "HAVE_METADATA", "HAVE_CURRENT_DATA", "HAVE_FUTURE_DATA", "HAVE_ENOUGH_DATA"];
    var NETWORK = ["NETWORK_EMPTY", "NETWORK_IDLE", "NETWORK_LOADING", "NETWORK_NO_SOURCE"];
    function audioSnapshot() {
      if (!audio) return { element: null };
      var err = audio.error;
      var snap = {
        src: audio.currentSrc || audio.src, readyState: READY[audio.readyState] || audio.readyState,
        networkState: NETWORK[audio.networkState] || audio.networkState,
        error: err ? (MEDIA_ERRORS[err.code] || err.code) + (err.message ? " (" + err.message + ")" : "") : null,
        paused: audio.paused, ended: audio.ended, muted: audio.muted, volume: audio.volume,
        currentTime: Math.round(audio.currentTime * 1000) / 1000, duration: isFinite(audio.duration) ? Math.round(audio.duration * 1000) / 1000 : audio.duration,
        canPlayMp3: audio.canPlayType("audio/mpeg"), unlock: unlockState
      };
      try {
        if (navigator.userActivation) snap.userActivation = { hasBeenActive: navigator.userActivation.hasBeenActive, isActive: navigator.userActivation.isActive };
        if (typeof navigator.getAutoplayPolicy === "function") { try { snap.autoplayPolicy = { mediaelement: navigator.getAutoplayPolicy("mediaelement"), audiocontext: navigator.getAutoplayPolicy("audiocontext") }; } catch (e) { } }
        if (typeof navigator.getAutoplayPolicy === "function") snap.autoplayPolicy = navigator.getAutoplayPolicy("mediaelement");
        snap.visibility = document.visibilityState;
        snap.serviceWorker = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
      } catch (e) { }
      return snap;
    }
    function diag(debug, step, extra) {
      var entry = { t: Math.round(performance.now()) / 1000, step: step, audio: audioSnapshot() };
      if (extra) entry.info = extra;
      diagLog.push(entry);
      if (diagLog.length > 60) diagLog.shift();
      if (debug) console.info("[MBF intro audio] " + step, extra || "", entry.audio);
    }
    // Vérifie la ressource elle-même (statut HTTP, type MIME, taille) : debug seulement.
    function probeAudioResource(debug) {
      if (!debug || typeof window.fetch !== "function") return;
      var url = INTRO_AUDIO;
      try { url = new URL(INTRO_AUDIO, document.baseURI).href; } catch (e) { }
      window.fetch(url, { method: "HEAD", cache: "no-store" }).then(function (res) {
        console.info("[MBF intro audio] ressource", url, { status: res.status, type: res.headers.get("content-type"),
          length: res.headers.get("content-length"), acceptRanges: res.headers.get("accept-ranges") });
      }, function (err) {
        console.warn("[MBF intro audio] ressource inaccessible", url, err && err.message);
      });
    }
    function describeFailure(reason, err) {
      switch (reason) {
        case "autoplay-blocked":
          return "lecture automatique refusée par le navigateur (NotAllowedError) : aucune interaction utilisateur préalable sur la page ; l'intro continue sans son";
        case "load-error":
          return "fichier audio inaccessible ou illisible (" + ((audio && audio.error && MEDIA_ERRORS[audio.error.code]) || "erreur de chargement") + ") : vérifier le chemin " + INTRO_AUDIO + ", la réponse HTTP et le type MIME";
        case "load-timeout":
          return "chargement audio trop lent (> 2 s) : l'intro démarre sans son";
        case "not-engaged":
          return "play() accepté mais aucune progression de la lecture (> 2,5 s) : l'intro démarre sans son";
        case "play-error":
          return "échec de play() : " + (err && (err.name + " – " + err.message));
        case "stalled":
          return "position audio figée pendant plus de 1,5 s : poursuite sans son";
        default:
          return reason;
      }
    }

    function removeUnlock() {
      if (!unlockHandler) return;
      ["pointerdown", "touchend", "keydown", "click"].forEach(function (name) {
        document.removeEventListener(name, unlockHandler, true);
      });
      unlockHandler = null;
    }

    function preload() {
      if (audio) return;
      try {
        audio = new Audio();
        audio.preload = "auto";
        audio.src = INTRO_AUDIO;
        audioReady = new Promise(function (resolve) {
          var ok = function () { resolve(true); };
          audio.addEventListener("canplaythrough", ok, { once: true });
          audio.addEventListener("canplay", ok, { once: true });
          audio.addEventListener("error", function () { audioLoadError = audio.error; resolve(false); }, { once: true });
          if (audio.readyState >= 3) ok();
        });
        audio.load();
      } catch (e) {
        audio = null;
        audioReady = Promise.resolve(false);
      }
      // Un geste utilisateur survenu avant l'intro (clic sur l'écran de
      // chargement, touche…) autorise la lecture : play() dans le geste,
      // puis pause() dès que la lecture est acceptée (les 150 premières ms du
      // fichier sont silencieuses, rien n'est audible).
      if (audio) {
        unlockHandler = function () {
          if (!audio || unlockState === "granted") return;
          var p;
          try { p = audio.play(); } catch (e) { return; }
          if (!p || !p.then) { unlockState = "granted"; try { audio.pause(); audio.currentTime = 0; } catch (e) { } removeUnlock(); return; }
          p.then(function () {
            unlockState = "granted";
            try { audio.pause(); audio.currentTime = 0; } catch (e) { }
            removeUnlock();
          }, function (err) {
            if (err && err.name === "NotAllowedError") { unlockState = "refused"; return; }
            unlockState = "granted"; // AbortError & co : le geste a été accepté
            try { audio.pause(); audio.currentTime = 0; } catch (e) { }
            removeUnlock();
          });
        };
        ["pointerdown", "touchend", "keydown", "click"].forEach(function (name) {
          document.addEventListener(name, unlockHandler, true);
        });
      }
      try {
        if (document.fonts && document.fonts.load) {
          document.fonts.load('400 14px "League Spartan"');
          document.fonts.load('600 14px "League Spartan"');
        }
      } catch (e) { }
      var img = new Image();
      img.src = INTRO_LOGO;
    }

    /* ---------- utilitaires ---------- */
    function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
    function lerp(a, b, p) { return a + (b - a) * p; }
    function linear(p) { return p; }
    function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }
    function easeInCubic(p) { return p * p * p; }
    function easeInOutCubic(p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }
    function easeInOutSine(p) { return -(Math.cos(Math.PI * p) - 1) / 2; }
    function easeOutBack(p) { var c = 1.5; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); }
    function springOut(p) { return p >= 1 ? 1 : 1 - Math.exp(-6.5 * p) * Math.cos(5.2 * p); }
    function seg(t, a, b, ease) { var p = clamp01((t - a) / (b - a)); return ease ? ease(p) : p; }
    function bump(p) { return p <= 0 || p >= 1 ? 0 : Math.sin(Math.PI * p); }
    function easeOutQuint(p) { return 1 - Math.pow(1 - p, 5); }
    function easeInQuart(p) { return p * p * p * p; }
    function easeInOutQuart(p) { return p < 0.5 ? 8 * p * p * p * p : 1 - Math.pow(-2 * p + 2, 4) / 2; }
    // Ressort amorti : réponse indicielle en forme fermée, normalisée sur [0,1] (déterministe,
    // donc compatible avec la navigation dans la timeline). zeta < 1 : léger dépassement ;
    // zeta = 1 : amortissement critique. w règle la vivacité pour une durée unitaire.
    function spring(zeta, w) {
      var f;
      if (zeta < 1) {
        var wd = w * Math.sqrt(1 - zeta * zeta);
        f = function (p) { return 1 - Math.exp(-zeta * w * p) * (Math.cos(wd * p) + (zeta * w / wd) * Math.sin(wd * p)); };
      } else {
        f = function (p) { return 1 - Math.exp(-w * p) * (1 + w * p); };
      }
      var end = f(1);
      return function (p) { return p <= 0 ? 0 : p >= 1 ? 1 : f(p) / end; };
    }
    // Trois masses visuelles : petits éléments (marqueurs, arrêts, pastilles), composants
    // moyens (fiche, mots du logo) et grandes surfaces (bottom sheet) — dépassement 4 %, < 1 %, 0.
    var springSnap = spring(0.72, 11);
    var springSoft = spring(0.88, 9.5);
    var springHeavy = spring(1, 8);
    // Impulsion : saut immédiat puis retour à zéro par ressort (accent sur un temps fort).
    function hit(p) { return p <= 0 || p >= 1 ? 0 : 1 - springSnap(p); }
    function invEase(ease, y) { var lo = 0, hi = 1; for (var i = 0; i < 24; i++) { var mid = (lo + hi) / 2; if (ease(mid) < y) lo = mid; else hi = mid; } return (lo + hi) / 2; }
    function snapBeat(t) { var k = Math.ceil((t - INTRO_BEAT_ORIGIN) / INTRO_BEAT - 1e-6); return INTRO_BEAT_ORIGIN + k * INTRO_BEAT; }
    function hash01(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000; }
    function st(el, prop, value) {
      var cache = el.__mbfStyle || (el.__mbfStyle = {});
      if (cache[prop] === value) return;
      cache[prop] = value;
      el.style[prop] = value;
    }
    function fx(n) { return Math.round(n * 1000) / 1000; }
    function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
    function fragment(html) { var tpl = document.createElement("template"); tpl.innerHTML = html.trim(); return tpl.content; }
    function firstOf(html) { return fragment(html).firstElementChild; }

    /* ---------- réutilisation des générateurs de l'application ---------- */
    // Même algorithme que adjustBrightness (logic.js) : repli si la fonction n'est pas chargée.
    function adjustBrightness(hex, percent) {
      if (typeof window.adjustBrightness === "function") { try { return window.adjustBrightness(hex, percent); } catch (e) { } }
      var num = parseInt(hex.replace("#", ""), 16), amt = Math.round(2.55 * percent);
      var R = (num >> 16) + amt, G = (num >> 8 & 0x00FF) + amt, B = (num & 0x0000FF) + amt;
      return "#" + (0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 + (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 + (B < 255 ? B < 1 ? 0 : B : 255)).toString(16).slice(1);
    }
    // Même règle que TextColorUtils.getOptimal (logic.js) : contraste 4,5 entre #1a1a1a et #f8f9fa.
    function textColorFor(bg) {
      if (window.TextColorUtils && typeof window.TextColorUtils.getOptimal === "function") { try { return window.TextColorUtils.getOptimal(bg); } catch (e) { } }
      var dark = "#1a1a1a", light = "#f8f9fa";
      function lum(hex) {
        var c = [1, 3, 5].map(function (i) { var v = parseInt(hex.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      }
      var l = lum(bg), ld = lum(dark), ll = lum(light);
      var cd = l > ld ? (l + 0.05) / (ld + 0.05) : (ld + 0.05) / (l + 0.05);
      var cl = l > ll ? (l + 0.05) / (ll + 0.05) : (ll + 0.05) / (l + 0.05);
      var mediumDark = l >= 0.12 && l <= 0.35;
      if (cd >= 4.5 && cl >= 4.5) return mediumDark ? light : (l > 0.18 ? dark : light);
      if (cd >= 4.5) return mediumDark ? light : dark;
      if (cl >= 4.5) return light;
      if (mediumDark || l < 0.15) return light;
      return cd > cl ? dark : light;
    }
    function tr(key, fallback) {
      if (typeof window.t === "function") { try { var v = window.t(key); if (v && v !== key) return v; } catch (e) { } }
      return fallback;
    }
    // Marqueur véhicule : balisage de vehicleIcon(color) (logic.js). Le même
    // gabarit est reproduit si la fonction n'est pas chargée.
    function vehicleMarkerHTML(color) {
      if (typeof window.vehicleIcon === "function" && window.L) {
        try { var icon = window.vehicleIcon(color); if (icon && icon.options && icon.options.template) return icon.options.template.innerHTML; } catch (e) { }
      }
      var lighter = adjustBrightness(color, 30), darker = adjustBrightness(color, -20);
      var markerStyle = "background: linear-gradient(135deg, " + lighter + " 0%, " + color + " 50%, " + darker + " 100%); --vehicle-pulse-mid: " + color + "20; --vehicle-pulse-end: " + color + "00; width: 12px; height: 12px; display: block; left: -6px; top: -6px; position: relative; border-radius: 50%; border: 2px solid white; transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1); cursor: pointer;";
      var arrowStyle = "position: absolute; width: 16px; height: 16px; left: calc(50% - 2px); top: calc(50% - 8px); transform-origin: 2px 50%; transform: rotate(-90deg); transition: var(--mbf-arrow-transition, all 0.4s cubic-bezier(0.4, 0, 0.2, 1));";
      return '<div style="position: relative;" class="marker-container"><span style="' + markerStyle + '" class="marker-icon enhanced-marker">' +
        '<svg class="marker-arrow" style="' + arrowStyle + '" viewBox="0 0 24 24">' +
        '<path d="M8 4 L16 12 L8 20" fill="none" stroke="rgba(0, 0, 0, 0.3)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" transform="translate(1, 1)"></path>' +
        '<path d="M8 4 L16 12 L8 20" fill="none" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"></path>' +
        '<defs><linearGradient x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" style="stop-color:' + lighter + ';stop-opacity:1"></stop><stop offset="100%" style="stop-color:' + darker + ';stop-opacity:1"></stop></linearGradient></defs>' +
        '<path d="M8 4 L16 12 L8 20" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" class="marker-arrow-path"></path></svg></span></div>';
    }
    // Badges d'options du véhicule : getVehicleOptionsBadges(model) (logic.js), sinon le même gabarit
    // (pictogrammes simplifiés : le conteneur d'options est replié dans la fiche, comme dans l'application).
    function vehicleOptionBadges(model) {
      if (typeof window.getVehicleOptionsBadges === "function") { try { return window.getVehicleOptionsBadges(model); } catch (e) { } }
      var badgeStyle = "padding: 6px 10px; background: #0000002e; font-weight: normal; white-space: nowrap; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); border-radius: 10px; display: inline-flex; align-items: center; gap: 6px; height: 20px;";
      var svgStyle = "display: inline-block; vertical-align: top; position: relative; top: -1px;";
      var textStyle = "display: inline-block; line-height: 20px; vertical-align: middle; position: relative; top: 1px;";
      function badge(svg, label) { return '<span style="' + badgeStyle + '">' + svg + '<span style="' + textStyle + '">' + esc(label) + '</span></span> '; }
      var out = badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M10.5 5L9.97 3.66C9.62 2.78 8.38 2.78 8.03 3.66L6.96 6.38C6.86 6.64 6.64 6.86 6.38 6.96L3.66 8.03C2.78 8.38 2.78 9.62 3.66 9.97L6.38 11.04C6.64 11.14 6.86 11.36 6.96 11.62L8.03 14.34C8.38 15.22 9.62 15.22 9.97 14.34L11.04 11.62C11.14 11.36 11.36 11.14 11.62 11.04L14.34 9.97C15.22 9.62 15.22 8.38 14.34 8.03L12.98 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path><path d="M16.49 13.35C16.67 12.88 17.33 12.88 17.51 13.35L18.31 15.38C18.37 15.52 18.48 15.63 18.62 15.69L20.65 16.49C21.12 16.67 21.12 17.33 20.65 17.51L18.62 18.31C18.48 18.37 18.37 18.48 18.31 18.62L17.51 20.65C17.33 21.12 16.67 21.12 16.49 20.65L15.69 18.62C15.63 18.48 15.52 18.37 15.38 18.31L13.35 17.51C12.88 17.33 12.88 16.67 13.35 16.49L15.38 15.69C15.52 15.63 15.63 15.52 15.69 15.38L16.49 13.35Z" stroke="currentColor" stroke-width="1.5"></path></svg>', model.name);
      var p = model.params || {};
      if (p.isElectric) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M11.9 5L7.5 13.615H13V19L18.5 9.308H13L11.9 5Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>', tr("electric", "Électrique"));
      if (p.isHybrid) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 1.5a10.5 10.5 0 1 1-9.1 5.25" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"></path><path d="M4.25 1.53l3.18 3.18-1.59 1.59a2.25 2.25 0 1 1-3.18-3.18l1.59-1.59z" stroke="#FFFFFF" stroke-width="1.5"></path><path d="M12 7l-3 6a3 3 0 1 0 6 0l-3-6z" stroke="#FFFFFF" stroke-width="1.5" stroke-linejoin="round"></path></svg>', tr("hybrid", "Hybride"));
      if (p.isGnv) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="#ffffff"><path d="M17,8C8,10,5.9,16.17,3.82,21.34L5.71,22l1-2.3A4.49,4.49,0,0,0,8,20C19,20,22,3,22,3,21,5,14,5.25,9,6.25S2,11.5,2,13.5a6.22,6.22,0,0,0,1.75,3.75C7,8,17,8,17,8Z"></path></svg>', tr("gnv", "GNV"));
      if (p.isUsbPlugs) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="17" r="1" stroke="currentColor" stroke-width="1.5"></circle><circle cx="8" cy="9" r="1" stroke="currentColor" stroke-width="1.5"></circle><path d="M12 16V6M10.5 7.5L12 6l1.5 1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path><path d="M8 10v1.03c0 .87.57 1.65 1.4 1.91l1.4.44c.71.22 1.2.88 1.2 1.62" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path><path d="M16 11v1.03c0 .87-.57 1.65-1.4 1.91l-1.4.44c-.71.22-1.2.88-1.2 1.62" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path><rect x="15" y="9" width="2" height="2" rx="0.5" stroke="currentColor" stroke-width="1.5"></rect><path d="M7 3.34A10 10 0 1 1 3.34 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path></svg>', tr("usb", "USB"));
      if (p.isAirConditioned) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M27 5H5a3 3 0 0 0-3 3v5a3 3 0 0 0 3 3h.1l-.1.9a1 1 0 0 0 1 1.1h20a1 1 0 0 0 1-1.1l-.1-.9h.1a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3zM7.1 16l.1-1h17.6l.1 1zm20.9-3a1 1 0 0 1-1 1h-.3l-.01-.1a1 1 0 0 0-1-.9H6.3a1 1 0 0 0-1 .9L5.3 14H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h22a1 1 0 0 1 1 1z" fill="currentColor"></path><path d="M9 20c-.4 1.2-1.5 2.6-3.2 3.3M15 20c0 1.5-.3 3.5-1.6 5.2M17 20c0 1.5.3 3.5 1.6 5.2M23 20c.4 1.2 1.5 2.6 3.2 3.3" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"></path></svg>', tr("ac", "Climatisé"));
      if (p.isHeatingUnit) out += badge('<svg style="' + svgStyle + '" width="17" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><path d="M466 136H138c-25 0-46 21-46 46v247c0 25 21 46 46 46h328c25 0 46-21 46-46V182c0-25-21-46-46-46zm19 293c0 10-9 19-19 19H138c-10 0-19-9-19-19V182c0-10 9-19 19-19h328c10 0 19 9 19 19z"></path><path d="M191 186c-21 0-37 17-37 37v165c0 21 17 37 37 37s37-17 37-37V223c0-21-17-37-37-37zm111 0c-21 0-37 17-37 37v165c0 21 17 37 37 37s37-17 37-37V223c0-21-17-37-37-37zm111 0c-21 0-37 17-37 37v165c0 21 17 37 37 37s37-17 37-37V223c0-21-17-37-37-37z"></path><path d="M105 203H58a14 14 0 0 0 0 27h47a14 14 0 0 0 0-27zm0 178H58a14 14 0 0 0 0 27h47a14 14 0 0 0 0-27zM47 79a14 14 0 0 0-13 14v145a14 14 0 0 0 27 0V93a14 14 0 0 0-14-14zm0 213a14 14 0 0 0-13 14v156a14 14 0 0 0 27 0V306a14 14 0 0 0-14-14zM81 37H14A14 14 0 0 0 0 50v73a14 14 0 0 0 14 14h67a14 14 0 0 0 14-14V50a14 14 0 0 0-14-13zM68 110H27V64h41z"></path></svg>', tr("hot", "Chauffé"));
      return out;
    }
    var DEPARTURE_RSS = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4a16 16 0 0 1 16 16"/><path d="M4 11a9 9 0 0 1 9 9"/><circle cx="4" cy="20" r="1"/></svg>';
    // Pastille de passage : createDeparturePill (logic.js) quand il est chargé, sinon le même élément.
    function departurePill(minutes, realtime, now, color, textColor) {
      if (typeof window.createDeparturePill === "function" && window.Transit && typeof window.Transit.minutesUntil === "function") {
        try {
          var pill = window.createDeparturePill({ time: now + minutes * 60 + (minutes ? 0 : 30), realtime: realtime, timezone: "Europe/Paris" }, false, now, { color: color, textColor: textColor });
          if (pill && pill.nodeType === 1) return pill;
        } catch (e) { }
      }
      var el = document.createElement("span");
      el.className = "bs-fav-time-pill bs-departure-pill" + (realtime ? "" : " is-theoretical");
      if (realtime) el.innerHTML = DEPARTURE_RSS;
      var label = document.createElement("span");
      label.textContent = minutes <= 1 ? tr("imminent", "imminent") : minutes + " " + tr("min", "min");
      el.appendChild(label);
      return el;
    }

    /* ---------- fiche véhicule : même balisage que generatePopupContent / buildVehiclePopupStops ---------- */
    function popupHTML() {
      var demo = INTRO_DEMO_VEHICLE, color = INTRO_LINES[demo.line].color, textColor = textColorFor(color), id = "mbf-intro-demo";
      var iconCheck = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      var iconClock = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
      var iconOccupancy = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
      var iconStatus = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"> <path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239 20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315 17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046 18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path> </svg>';
      var header = '<div class="stops-header-widget"><div class="stops-icons-row">' +
        '<span class="stops-icon-badge parc-pill" id="parc-badge-' + id + '" data-in="pill1" style="cursor:pointer;"><span class="stops-badge-label" style="opacity:1 !important; max-width:none !important;">' + esc(demo.parc) + '</span></span>' +
        '<span data-in="pill2"><span class="stops-icon-badge" style="border: 2px solid #15d85d44; "><span style="display:flex; align-items:center;">' + iconCheck + '</span><span class="stops-badge-label">' + esc(tr("ontime", "À l'heure")) + '</span></span></span>' +
        '<span class="stops-icon-badge" data-in="pill3">' + iconClock + '<span class="stops-badge-label">' + esc(tr("scheduled", "Service planifié")) + '</span></span>' +
        '<span class="stops-icon-badge" data-in="pill4">' + iconOccupancy + '<span class="stops-badge-label">' + esc(tr("fewseatsavailable", "Peu de places disponibles")) + '</span></span>' +
        '<span class="stops-icon-badge" data-in="pill4" data-delay="0.08">' + iconStatus + '<span class="stops-badge-label">En route</span></span>' +
        '</div></div>';
      var rows = demo.stops.map(function (s) {
        var corres = (s[5] || []).map(function (lid) {
          var col = INTRO_LINES[lid].color;
          return '<span class="ripple-container" style="background:' + col + '; color:' + textColorFor(col) + '; padding: 4px 13px 2px; border-radius:6px; font-size:10px; font-weight:700; cursor:pointer; display:inline-flex; align-items:center; gap:3px; transition:transform 0.15s ease;">' + esc(lid) + '</span>';
        }).join("");
        var corresHTML = corres ? '<div data-in="' + s[3] + '" data-delay="' + (s[4] + 0.1) + '" style="display:flex; gap:4px; flex-wrap:wrap; justify-content: right;">' + corres + '</div>' : "";
        return '<li style="list-style: none; padding: 0px; display: flex; flex-direction: column; margin-bottom: 2px;">' +
          '<div data-in="' + s[3] + '" data-delay="' + s[4] + '" style="display:flex; justify-content: space-between; align-items:flex-start;">' +
          '<div class="stop-name-container" style="position: relative; overflow: hidden; max-width: 70%; white-space: nowrap;"><div class="stop-name-wrapper" style="position: relative; display: inline-block; padding-right: 10px;">' +
          '<div class="stop-name" style="position: relative; display: inline-block; cursor:pointer; text-decoration-style: dotted; transition: opacity 0.15s ease;">' + esc(s[0]) + '</div></div></div>' +
          '<div class="time-container" style="position: relative; min-height: 1.2em; text-align: right;">' +
          '<div class="time-display" data-time-left="' + esc(s[1]) + '" data-departure-time="' + esc(s[1]) + '" style="' + (s[2] ? "" : "font-style:italic") + '">' + esc(s[1]) + '</div>' +
          '<svg class="time-indicator" style="' + (s[2] ? "" : "display:none") + '" xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="rss-waves"><path class="rss-arc-large" d="M4 4a16 16 0 0 1 16 16"></path><path class="rss-arc-small" d="M4 11a9 9 0 0 1 9 9"></path></g><circle class="rss-dot" cx="5" cy="19" r="1"></circle></svg>' +
          '</div></div>' + corresHTML + '</li>';
      }).join("");
      var nextStops = '<div style="position: relative; max-height: 120px;"><ul style="padding: 0; margin: 0; list-style-type: none; max-height: 120px;">' + rows + '</ul></div>';
      var share = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="' + textColor + '" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3C10.3431 3 9 4.34315 9 6C9 7.65685 10.3431 9 12 9C13.6569 9 15 7.65685 15 6" /><path d="M5.5 15C3.84315 15 2.5 16.3431 2.5 18C2.5 19.6569 3.84315 21 5.5 21C7.15685 21 8.5 19.6569 8.5 18" /><path d="M18.5 21C16.8431 21 15.5 19.6569 15.5 18C15.5 16.3431 16.8431 15 18.5 15C20.1569 15 21.5 16.3431 21.5 18" /><path d="M20 13C20 10.6106 18.9525 8.46589 17.2916 7M4 13C4 10.6106 5.04752 8.46589 6.70838 7M10 20.748C10.6392 20.9125 11.3094 21 12 21C12.6906 21 13.3608 20.9125 14 20.748" /></svg>';
      var navigate = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="' + textColor + '" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>';
      return '<div class="popup-container" data-vehicle-id="' + id + '" style="box-shadow: 0px 0px 20px 0px ' + color + '9c; background-color: ' + color + '9c; color: ' + textColor + ';">' +
        '<div class="vehicle-info-section" style="color: ' + textColor + ';">' +
        '<div class="light-beam beam1"></div><div class="light-beam beam2"></div><div class="light-beam beam3"></div>' +
        '<div class="vehicle-main-content"><div class="vehicle-popup-heading"><div class="vehicle-popup-heading-text">' +
        '<p class="vehicle-network-name" data-in="card" data-delay="0.06" data-dur="0.5">' + esc(INTRO_NETWORK) + '</p>' +
        '<p class="line-title" data-in="card" data-delay="0.1" data-dur="0.5">' + esc(tr("line", "Ligne")) + ' ' + esc(demo.line) + '</p>' +
        '<p class="vehicle-direction" id="popup-direction-' + id + '" data-in="cardTitle">➜ ' + esc(demo.destination) + '</p>' +
        '</div><div class="vehicle-popup-actions" data-in="cardTitle" data-delay="0.05"><div class="vehicle-popup-buttons">' +
        '<button type="button" title="Naviguer" class="share-button">' + navigate + '</button>' +
        '<button type="button" title="' + esc(tr("share", "Partager")) + '" class="share-button">' + share + '</button>' +
        '</div></div></div>' +
        '<div><div class="vehicle-brand-container"></div><div class="vehicle-options-container"><div class="options-scroll-area">' +
        '<div id="vehicle-options-' + id + '" style="max-height: 0; overflow: hidden; opacity: 0; transition: max-height 0.45s cubic-bezier(0.25,1.5,0.5,1), opacity 0.3s ease, margin-top 0.3s ease; margin-top: 0;">' +
        '<div class="options custom-scrollbar">' + vehicleOptionBadges(demo.model) + '</div></div></div></div></div>' +
        '</div></div>' +
        '<div class="mbf-intro-unfold"><div class="stops-section" data-in="cardDir" data-dur="0.5" style="color: ' + textColor + ';">' +
        '<div class="stops-header" id="popup-header-' + id + '">' + header + '</div>' +
        '<p class="vehicle-service-alert" hidden></p>' +
        '<ul><div id="popup-stops-' + id + '" class="nextStopsContent next-stops-content">' + nextStops + '</div></ul>' +
        '<pre class="vehicle-prediction-debug" hidden></pre>' +
        '</div></div></div>';
    }

    /* ---------- bottom sheet : clone du vrai #bottom-sheet + section « arrêt le plus proche » ---------- */
    function buildSheet() {
      var real = document.getElementById("bottom-sheet");
      var sheet = real ? real.cloneNode(true) : firstOf(INTRO_SHEET_HTML);
      // Neutralisation : aucun gestionnaire, aucun état dynamique hérité.
      var all = sheet.querySelectorAll("*");
      for (var i = 0; i < all.length; i++) {
        var el = all[i], attrs = el.attributes;
        for (var a = attrs.length - 1; a >= 0; a--) { if (/^on/i.test(attrs[a].name)) el.removeAttribute(attrs[a].name); }
      }
      ["bs-stop-view", "bs-nearest-stop-section", "bs-nearest-served-stop-section", "bs-vehicle-options-panel", "bs-drag-fill"].forEach(function (id) {
        var el = sheet.querySelector("#" + id);
        if (el) el.parentNode.removeChild(el);
      });
      sheet.className = "bs-collapsed";
      sheet.removeAttribute("style");
      delete sheet.dataset.stopView;
      var title = sheet.querySelector("#bs-handle-title");
      if (title && title.dataset.saved) { title.innerHTML = title.dataset.saved; delete title.dataset.saved; }
      var buttons = sheet.querySelector("#bs-handle-buttons");
      if (buttons) buttons.style.display = "flex";
      var search = sheet.querySelector("#bs-search-wrapper");
      if (search) { search.style.display = ""; search.setAttribute("data-in", "search"); }
      var input = sheet.querySelector("#bs-search-input");
      if (input) { input.value = ""; input.readOnly = true; input.tabIndex = -1; if (!input.placeholder) input.placeholder = tr("search_placeholder", "Rechercher une ligne, un véhicule, une destination..."); }
      var results = sheet.querySelector("#bs-search-results");
      if (results) { results.style.display = "none"; results.innerHTML = ""; }
      var clear = sheet.querySelector("#bs-search-clear");
      if (clear) clear.style.display = "none";
      // Au premier lancement, l'app affiche la section favoris (vide) et la tuile « Signaler un
      // problème » (_refreshBottomSheetFavorites, _injectReportButton) : même contenu ici.
      var favorites = sheet.querySelector("#bs-favorites-section");
      if (favorites) { favorites.style.display = "block"; var favList = favorites.querySelector("#bs-favorites-list"); if (favList) favList.innerHTML = ""; }
      var report = sheet.querySelector("#bs-report-section");
      if (!report) {
        var realReport = document.getElementById("bs-report-section");
        report = realReport ? realReport.cloneNode(true) : firstOf(INTRO_REPORT_HTML
          .replace("__LABEL__", esc(tr("report_open_btn", "Signaler un problème")))
          .replace("__SUB__", esc(tr("report_open_sub", "Retard, panne..."))));
        var host = favorites ? favorites.parentNode : sheet.querySelector("#bs-content");
        if (host) host.insertBefore(report, favorites || host.firstChild);
      }
      var reportBtn = report.querySelector("button"); if (reportBtn) reportBtn.tabIndex = -1;
      report.setAttribute("data-in", "search"); report.setAttribute("data-delay", "0.06");
      var networkName = sheet.querySelector("#bs-network-name");
      if (networkName) { networkName.hidden = false; networkName.textContent = INTRO_NETWORK; }
      if (title) title.setAttribute("data-in", "tiles");
      var tiles = sheet.querySelectorAll("#bs-navigation .bs-tile");
      var tileDelays = [0, 0.045, 0.08, 0.105, 0.12];
      for (var k = 0; k < tiles.length; k++) { tiles[k].setAttribute("data-in", "sheetTitle"); tiles[k].setAttribute("data-delay", String(tileDelays[Math.min(k, tileDelays.length - 1)])); tiles[k].setAttribute("data-dur", "0.3"); tiles[k].setAttribute("data-fx", "pop"); }
      // Section « arrêts à proximité » : même structure que _ensureNearestStopSection /
      // _renderNearestStopWidget / _renderStopPassages (logic.js).
      var content = sheet.querySelector("#bs-content");
      if (content) {
        var deps = INTRO_DEMO_DEPARTURES;
        var section = firstOf('<div id="bs-nearest-stop-section" style="margin-right: 37px; margin-left: 37px; margin-top: 0px; display:block;">' +
          '<div style="display:flex; align-items:center; gap:6px; margin-bottom:0px; padding:0 2px;"></div>' +
          '<div id="bs-nearest-stop-wrapper" style="position:relative;"><div id="bs-nearest-stop-scroll" style="max-height:200px; overflow:hidden; transition:max-height 0.4s cubic-bezier(0.4,0,0.2,1); border-radius: 0px 0px 15px 15px;">' +
          '<div id="bs-nearest-stop-content"><div style="margin-bottom:0;">' +
          '<div data-in="dep1" data-dur="0.3" style="font-size:17px; color:rgba(255,255,255,0.55); margin-bottom:8px; padding:0 2px;">' + esc(deps.stop + " · " + deps.distance) + '</div>' +
          '<div class="mbf-intro-cards"></div></div></div></div></div></div>');
        var cards = section.querySelector(".mbf-intro-cards");
        var now = Math.floor(Date.now() / 1000);
        var busIcon = function (stroke) { return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239 20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315 17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046 18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5"/></svg>'; };
        deps.cards.forEach(function (c) {
          var color = INTRO_LINES[c[0]].color, textColor = textColorFor(color);
          var card = firstOf('<div data-in="' + c[2] + '" data-delay="' + c[3] + '" data-dur="0.3" style="border-radius: 18px; overflow: hidden; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.12); margin-bottom: 10px;">' +
            '<div style="position: relative; padding: 11px 14px 10px; overflow: hidden; background: ' + color + '; display: flex; align-items: center; justify-content: space-between;">' +
            '<div class="bs-fav-beam bs-fav-beam1"></div><div class="bs-fav-beam bs-fav-beam2"></div>' +
            '<div style="display:flex; align-items:center; gap:8px; position:relative; z-index:1;">' + busIcon(textColor) +
            '<span style="font-size:16px; font-weight:700; color:' + textColor + ';">' + esc(tr("line", "Ligne")) + ' ' + esc(c[0]) + '</span></div>' +
            '<button type="button" class="bs-stop-line-fav-btn" style="background: rgba(255,255,255,0.18); border: none; border-radius: 10px; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; cursor: pointer; color: ' + textColor + '; font-size: 18px; flex-shrink: 0; position: relative; z-index: 1; transition: transform 0.2s ease, background 0.2s ease;">☆</button>' +
            '</div>' +
            '<div style="padding: 10px 14px 12px;"><div style="display: flex; align-items: center; gap: 6px; margin-bottom: 8px;">' +
            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.6)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>' +
            '<span style="font-size:13px; color:rgba(255,255,255,0.75); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + esc(c[1]) + '</span></div>' +
            '<div class="bs-departure-group"><div class="bs-departure-row"><div class="bs-fav-times"></div>' +
            '<button type="button" class="bs-departure-toggle" hidden aria-expanded="false">+</button></div>' +
            '<div class="bs-fav-times bs-departure-extra" hidden></div></div></div></div>');
          var times = card.querySelector(".bs-fav-times");
          c[4].forEach(function (p) { times.appendChild(departurePill(p[0], p[1], now, color, textColor)); });
          cards.appendChild(card);
        });
        var fav = sheet.querySelector("#bs-favorites-section");
        if (fav && fav.nextSibling) content.insertBefore(section, fav.nextSibling); else content.appendChild(section);
      }
      return sheet;
    }

    // Classes que Leaflet pose sur le conteneur de la carte (leaflet-container, leaflet-touch,
    // leaflet-retina…) : reprises de la carte réelle, sinon déduites comme L.Map._initLayout.
    function leafletContainerClasses() {
      var mapEl = document.getElementById("map");
      if (mapEl && mapEl.classList.contains("leaflet-container")) {
        return Array.prototype.filter.call(mapEl.classList, function (c) { return /^leaflet-(container|touch|retina|safari|fade-anim|grab|touch-drag|touch-zoom)$/.test(c); }).join(" ");
      }
      var touch = !window.L || (window.L.Browser && window.L.Browser.touch) || "ontouchstart" in window || (navigator.maxTouchPoints > 0);
      var retina = (window.devicePixelRatio || 1) > 1;
      return "leaflet-container" + (touch ? " leaflet-touch" : "") + (retina ? " leaflet-retina" : "") + " leaflet-fade-anim leaflet-grab leaflet-touch-drag leaflet-touch-zoom";
    }

    function stylesheetHref(match, fallback) {
      var link = document.querySelector('link[rel~="stylesheet"][href*="' + match + '"]');
      return link ? link.getAttribute("href") : fallback;
    }

    /* ---------- géométrie des tracés ---------- */
    function buildRoute(def) {
      var pts = def.points, radius = 42, out = [];
      function unit(a, b) { var dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l, l]; }
      out.push([pts[0][0], pts[0][1]]);
      for (var i = 1; i < pts.length - 1; i++) {
        var p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
        var u0 = unit(p0, p1), u1 = unit(p1, p2);
        var r = Math.min(radius, u0[2] / 2, u1[2] / 2);
        var a = [p1[0] - u0[0] * r, p1[1] - u0[1] * r], b = [p1[0] + u1[0] * r, p1[1] + u1[1] * r];
        out.push(a);
        for (var k = 1; k < 8; k++) {
          var u = k / 8, w = 1 - u;
          out.push([w * w * a[0] + 2 * w * u * p1[0] + u * u * b[0], w * w * a[1] + 2 * w * u * p1[1] + u * u * b[1]]);
        }
        out.push(b);
      }
      out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
      var cum = [0];
      for (var j = 1; j < out.length; j++) cum.push(cum[j - 1] + Math.hypot(out[j][0] - out[j - 1][0], out[j][1] - out[j - 1][1]));
      var route = {
        id: def.id, cue: def.cue, color: INTRO_LINES[def.id].color, points: out, cum: cum, length: cum[cum.length - 1],
        pointAt: function (d) {
          if (d <= 0) return { x: out[0][0], y: out[0][1], a: Math.atan2(out[1][1] - out[0][1], out[1][0] - out[0][0]) };
          if (d >= route.length) { var n = out.length - 1; return { x: out[n][0], y: out[n][1], a: Math.atan2(out[n][1] - out[n - 1][1], out[n][0] - out[n - 1][0]) }; }
          var lo = 0, hi = cum.length - 1;
          while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
          var p = (d - cum[lo]) / ((cum[hi] - cum[lo]) || 1);
          return { x: lerp(out[lo][0], out[hi][0], p), y: lerp(out[lo][1], out[hi][1], p), a: Math.atan2(out[hi][1] - out[lo][1], out[hi][0] - out[lo][0]) };
        },
        nearest: function (x, y) {
          var best = 0, bd = Infinity;
          for (var q = 0; q < out.length; q++) { var dd = Math.hypot(out[q][0] - x, out[q][1] - y); if (dd < bd) { bd = dd; best = cum[q]; } }
          return best;
        }
      };
      return route;
    }

    /* =====================================================================
     *  Lecture
     * ===================================================================== */
    function play(options) {
      options = options || {};
      if (active) return active.api;
      playedThisSession = true;
      if (!audio && !options.silent) preload();
      removeUnlock();

      var debug = !!options.debug || devParam === "debug";
      var reduced = !!options.reduced || devParam === "reduced" || !!(reduceMotionQuery && reduceMotionQuery.matches);
      var persist = !devMode && !options.noPersist;
      var dark = !(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);

      var handoverResolve, doneResolve;
      var handover = new Promise(function (r) { handoverResolve = r; });
      var done = new Promise(function (r) { doneResolve = r; });
      var state = { started: false, finished: false, handedOver: false, dismissed: false, reason: null, lastT: 0, audio: "pending" };
      var api = {
        handover: handover, done: done, state: state, dismiss: dismiss,
        // Outils de développement uniquement (aucune commande utilisateur).
        skip: function () { finish("skip"); },
        start: function () { gateStart("api"); },
        time: function () { return clock.now(); },
        seek: function (t) { clock.seek(t); },
        pause: function () { clock.pause(); },
        resume: function () { clock.resume(); },
        mode: function () { return clock.mode + (clock.paused ? " (pause)" : ""); },
        diagnostics: function () { return diagLog.slice(); }
      };
      active = { api: api };

      var root, bg, glow, stage, mapBox, tiles, tctx, overlay, ctx, uiHost, shadow, markersBox, mapPane, markerPane, translateMode, popup, popupWrapper, popupTip, sheetSlot, sheet;
      var logoBox, parts, shine, flash, rings, hud, veil, gate, goBtn, gateState = "closed", unfold, unfoldH = 0, reveals = [], markers = [];
      var W = 0, H = 0, dpr = 1, base = 1, compact = false, logo = { x: 0, y: 0, w: 0, h: 0 }, pinDot = { x: 0, y: 0, fx: 0.5, fy: 0.5 };
      var routes = [], routeById = {}, stops = [], vehicles = [], streets = [], buildings = [], parks = [], sea = [];
      var hub = { x: 0, y: 20 };
      var raf = 0, watchdog = 0, resizeHandler = null, keyHandler = null;
      var stallSince = 0, hudAt = 0, frames = 0, fpsAt = 0, fps = 0, popupW = 303, sheetH = 0;
      var joinHandler = null, joining = false, joinedAt = -1;
      var tileCache = { key: "" };

      function markSeen() {
        if (!persist) return;
        try { window.localStorage.setItem(INTRO_FLAG, "1"); } catch (e) { }
      }

      /* ---------- horloge ---------- */
      var clock = {
        mode: "silent", base: 0, t0: 0, paused: false, pauseT: 0, lastCt: -1, lastWall: 0,
        now: function () {
          if (!state.started) return 0;
          if (this.paused) return this.pauseT;
          var t;
          if (this.mode === "audio") {
            var ct = audio.currentTime, wall = performance.now();
            if (ct !== this.lastCt) { this.lastCt = ct; this.lastWall = wall; t = ct; }
            else t = ct + Math.min(0.1, (wall - this.lastWall) / 1000); // interpolation entre deux mises à jour
          } else {
            t = this.base + (performance.now() - this.t0) / 1000;
          }
          return t;
        },
        startSilent: function (from) { this.mode = "silent"; this.base = from || 0; this.t0 = performance.now(); state.started = true; },
        startAudio: function () { this.mode = "audio"; this.lastCt = -1; this.lastWall = performance.now(); state.started = true; },
        seek: function (t) {
          t = Math.max(0, Math.min(cues.end - 0.01, t));
          if (this.paused) this.pauseT = t;
          if (this.mode === "audio") { try { audio.currentTime = t; } catch (e) { } this.lastCt = -1; }
          else { this.base = t; this.t0 = performance.now(); }
        },
        pause: function () {
          if (this.paused) return;
          this.pauseT = this.now(); this.paused = true;
          if (this.mode === "audio") { try { audio.pause(); } catch (e) { } }
          window.clearTimeout(watchdog); // outil de développement : pas de chien de garde en pause
        },
        resume: function () {
          if (!this.paused) return;
          this.paused = false;
          window.clearTimeout(watchdog);
          watchdog = window.setTimeout(function () { finish("watchdog"); }, (Math.max(0, (reduced ? 3.2 : cues.end) - this.pauseT) + 6) * 1000);
          if (this.mode === "audio") { this.seek(this.pauseT); try { audio.play().catch(function () { }); } catch (e) { } }
          else { this.base = this.pauseT; this.t0 = performance.now(); }
        }
      };

      /* ---------- construction ---------- */
      function build() {
        if (!document.getElementById(INTRO_STYLE_ID)) {
          var style = document.createElement("style");
          style.id = INTRO_STYLE_ID;
          style.textContent = INTRO_CSS;
          document.head.appendChild(style);
        }
        root = firstOf(INTRO_HTML);
        root.setAttribute("data-theme", dark ? "dark" : "light");
        document.body.appendChild(root);
        bg = root.querySelector(".mbf-intro-bg");
        glow = root.querySelector(".mbf-intro-glow");
        veil = root.querySelector(".mbf-intro-veil");
        stage = root.querySelector(".mbf-intro-stage");
        mapBox = root.querySelector(".mbf-intro-map");
        tiles = root.querySelector(".mbf-intro-tiles");
        overlay = root.querySelector(".mbf-intro-overlay");
        uiHost = root.querySelector(".mbf-intro-ui");
        logoBox = root.querySelector(".mbf-intro-logo");
        shine = root.querySelector(".mbf-intro-shine");
        flash = root.querySelector(".mbf-intro-flash");
        rings = Array.prototype.slice.call(root.querySelectorAll(".mbf-intro-ring"));
        hud = root.querySelector(".mbf-intro-hud");
        gate = root.querySelector(".mbf-intro-gate");
        goBtn = root.querySelector(".mbf-intro-go");
        parts = {};
        Array.prototype.forEach.call(root.querySelectorAll(".mbf-intro-logo-part"), function (el) {
          var name = el.getAttribute("data-part");
          el.style.clipPath = INTRO_LOGO_PARTS[name];
          el.style.webkitClipPath = INTRO_LOGO_PARTS[name];
          parts[name] = el;
        });
        parts.pin.style.transformOrigin = (INTRO_PIN_DOT.fx * 100) + "% " + (INTRO_PIN_DOT.fy * 100) + "%";
        tctx = tiles.getContext("2d", { alpha: true });
        ctx = overlay.getContext("2d", { alpha: true });
        if (debug) hud.hidden = false;

        if (!reduced) buildUI();
        else { mapBox.style.display = "none"; uiHost.style.display = "none"; }

        keyHandler = function (event) {
          if (!debug) return;
          var t = clock.now();
          if (event.key === " ") { event.preventDefault(); clock.paused ? clock.resume() : clock.pause(); }
          else if (event.key === "ArrowRight") { event.preventDefault(); clock.seek(t + (event.shiftKey ? 1 : 0.25)); }
          else if (event.key === "ArrowLeft") { event.preventDefault(); clock.seek(t - (event.shiftKey ? 1 : 0.25)); }
          else if (event.key === ".") { clock.seek(t + 0.05); }
          else if (event.key === ",") { clock.seek(t - 0.05); }
          else if (event.key === "Home") { clock.seek(0); }
        };
        document.addEventListener("keydown", keyHandler, true);
        resizeHandler = function () { layout(); };
        window.addEventListener("resize", resizeHandler);
        window.addEventListener("orientationchange", resizeHandler);

        buildWorld();
        layout();
      }

      // Composants réels dans un Shadow DOM : marqueurs véhicules, fiche
      // véhicule (popup Leaflet), bottom sheet.
      function buildUI() {
        shadow = uiHost.attachShadow({ mode: "open" });
        var hrefs = [stylesheetHref("leaflet.css", "../src/defer/leaflet.css"), stylesheetHref("style.css", "style.css"), stylesheetHref("tabler-icons", INTRO_TABLER_CSS)];
        hrefs.forEach(function (href) {
          var link = document.createElement("link");
          link.rel = "stylesheet"; link.href = href;
          link.addEventListener("load", function () { measureReveals(); layout(); });
          shadow.appendChild(link);
        });
        Object.keys(INTRO_INJECTED_STYLES).forEach(function (id) {
          var real = document.getElementById(id), injected = document.createElement("style");
          injected.textContent = real ? real.textContent : INTRO_INJECTED_STYLES[id];
          shadow.appendChild(injected);
        });
        var style = document.createElement("style");
        style.textContent = INTRO_UI_CSS;
        shadow.appendChild(style);
        markersBox = document.createElement("div");
        markersBox.className = "mbf-intro-markers " + leafletContainerClasses();
        // Même mode que la carte réelle (logic.js vehicleTranslateMode) : la pulsation
        // s'applique au marqueur lui-même via les règles .mbf-translate de style.css.
        // window.CSS explicitement : welcome.js nomme « CSS » sa feuille de style.
        translateMode = !!(window.CSS && typeof window.CSS.supports === "function" && window.CSS.supports("translate", "1px 1px"));
        if (translateMode) markersBox.classList.add("mbf-translate");
        // Panes Leaflet comme dans L.Map._initPanes (map-pane > marker-pane, popup-pane ; z-index
        // 600 / 700 et règles .leaflet-fade-anim de leaflet.css) : le popup suit exactement le
        // marqueur, y compris sous la perspective de la carte.
        mapPane = firstOf('<div class="leaflet-pane leaflet-map-pane"></div>');
        markerPane = firstOf('<div class="leaflet-pane leaflet-marker-pane"></div>');
        mapPane.appendChild(markerPane);
        markersBox.appendChild(mapPane);
        shadow.appendChild(markersBox);
        // Popup Leaflet : même DOM que L.Popup (conteneur, wrapper, contenu, pointe, bouton de fermeture).
        var popupPane = firstOf('<div class="leaflet-pane leaflet-popup-pane mbf-intro-popup-pane"></div>');
        popup = firstOf('<div class="leaflet-popup leaflet-zoom-animated mbf-intro-popup" style="bottom: -7px;">' +
          '<div class="leaflet-popup-content-wrapper"><div class="leaflet-popup-content" style="width: 301px;">' + popupHTML() + '</div></div>' +
          '<div class="leaflet-popup-tip-container"><div class="leaflet-popup-tip"></div></div>' +
          '<a class="leaflet-popup-close-button" role="button" aria-label="Close popup" href="#close"><span aria-hidden="true">×</span></a></div>');
        popupWrapper = popup.querySelector(".leaflet-popup-content-wrapper");
        popupTip = popup.querySelector(".leaflet-popup-tip");
        popupWrapper.classList.add("show"); popupTip.classList.add("show");
        unfold = popup.querySelector(".mbf-intro-unfold");
        popupPane.appendChild(popup);
        mapPane.appendChild(popupPane);
        sheetSlot = document.createElement("div");
        sheetSlot.className = "mbf-intro-sheet-slot";
        sheet = buildSheet();
        sheetSlot.appendChild(sheet);
        shadow.appendChild(sheetSlot);
        reveals = Array.prototype.map.call(shadow.querySelectorAll("[data-in]"), function (el) {
          st(el, "opacity", "0");
          return { el: el, cue: el.getAttribute("data-in"), delay: parseFloat(el.getAttribute("data-delay") || "0"), dur: parseFloat(el.getAttribute("data-dur") || "0.42"), base: 1, pop: el.getAttribute("data-fx") === "pop" };
        });
      }
      // Opacité propre à chaque élément dans les feuilles de style réelles (ex. .vehicle-network-name 0.78) :
      // mesurée une fois les feuilles chargées, puis respectée par l'animation d'apparition.
      function measureReveals() {
        if (!reveals) return;
        var i, saved = [];
        for (i = 0; i < reveals.length; i++) { saved.push(reveals[i].el.style.opacity); reveals[i].el.style.opacity = ""; }
        for (i = 0; i < reveals.length; i++) { var o = parseFloat(getComputedStyle(reveals[i].el).opacity); reveals[i].base = isNaN(o) ? 1 : o; }
        for (i = 0; i < reveals.length; i++) { reveals[i].el.style.opacity = saved[i]; }
      }

      function buildWorld() {
        routes = INTRO_ROUTES.map(buildRoute);
        routes.forEach(function (r) { routeById[r.id] = r; });
        var drawDur = 1.0;
        INTRO_ROUTES.forEach(function (def) {
          var r = routeById[def.id];
          r.start = cues[def.cue];
          r.drawDur = drawDur;
          r.hubD = r.nearest(hub.x, hub.y);
          def.stops.forEach(function (s) {
            var d = s[3] ? r.hubD : s[0] * r.length, p = r.pointAt(d);
            if (!s[3] && Math.hypot(p.x - hub.x, p.y - hub.y) < 30) return;
            // l'arrêt apparaît sur le temps fort qui suit le passage du tracé (easing inversé)
            var at = s[3] ? cues.streets + 0.1 : snapBeat(r.start + invEase(easeInOutCubic, d / r.length) * drawDur + 0.03);
            stops.push({ route: r, d: d, x: p.x, y: p.y, name: s[1], at: at, seed: hash01(s[1]) });
          });
        });
        INTRO_VEHICLES.forEach(function (def, index) {
          var r = routeById[def.route];
          var v = { id: def.id, route: r, dir: def.dir, color: r.color, at: cues[def.cue], seed: hash01(def.id), el: null, arrow: null };
          if (def.meet) {
            var meetAt = cues[def.meet];
            if (def.speeds) {
              // profil de vitesse : fractions de la vitesse de référence, calculée pour atteindre le hub à meetAt
              var ref = (r.hubD - def.start * r.length) / (meetAt - v.at);
              v.profile = def.speeds.map(function (s) { return [s[0], s[1] * ref]; });
              v.d0 = def.start * r.length;
            } else {
              v.profile = [[0, def.speed]];
              v.d0 = r.hubD - def.dir * def.speed * (meetAt - v.at);
            }
          } else {
            v.profile = [[0, def.speed]];
            v.d0 = def.start * r.length;
          }
          if (markersBox) {
            // Même élément qu'un marqueur Leaflet portant vehicleIcon(color).
            var el = document.createElement("div");
            el.className = "leaflet-marker-icon my-custom-pin-enhanced leaflet-zoom-animated leaflet-interactive";
            el.setAttribute("role", "button");
            el.style.cssText = "margin-left: 0px; margin-top: 0px; width: 12px; height: 12px;";
            el.innerHTML = vehicleMarkerHTML(r.color);
            var gradient = el.querySelector("linearGradient"), path = el.querySelector(".marker-arrow-path");
            if (gradient && path) { gradient.id = "mbf-intro-arrow-" + index; path.setAttribute("stroke", "url(#" + gradient.id + ")"); }
            v.el = el; v.arrow = el.querySelector(".marker-arrow");
            // positions prédites : la flèche tourne sans transition (updateVehicleBearing, logic.js)
            v.arrow.style.setProperty("--mbf-arrow-transition", "none");
            markerPane.appendChild(el);
            markers.push(v);
          }
          vehicles.push(v);
        });
        // Fond de carte : rues (prolongements des segments de ligne + axes), îlots bâtis, parcs, mer.
        var seen = {};
        function street(x1, y1, x2, y2, kind) {
          var key = [x1, y1, x2, y2].join(",");
          if (seen[key]) return;
          seen[key] = true;
          streets.push({ x1: x1, y1: y1, x2: x2, y2: y2, kind: kind });
        }
        INTRO_ROUTES.forEach(function (def) {
          for (var i = 1; i < def.points.length; i++) {
            var a = def.points[i - 1], b = def.points[i];
            if (a[0] === b[0]) street(a[0], Math.max(-1500, Math.min(a[1], b[1]) - 140), a[0], Math.min(1500, Math.max(a[1], b[1]) + 140), "tertiary");
            else if (a[1] === b[1]) street(Math.max(-1500, Math.min(a[0], b[0]) - 140), a[1], Math.min(1500, Math.max(a[0], b[0]) + 140), a[1], "tertiary");
            else street(a[0], a[1], b[0], b[1], "tertiary");
          }
        });
        [[-1500, 80, 1500, 80], [-1500, -360, 1500, -360], [-360, -1500, -360, 460], [180, -1500, 180, 360], [-600, -640, 500, -640], [460, -1500, 460, 300], [-780, -1500, -780, 300], [-1500, 220, -200, 220], [-1500, -500, -300, -500], [340, 160, 1500, 160]].forEach(function (s) { street(s[0], s[1], s[2], s[3], "secondary"); });
        // voirie résidentielle : grille secondaire déterministe
        for (var gx = -1440; gx <= 1440; gx += 120) { var jx = Math.round((hash01("gx" + gx) - 0.5) * 50); street(gx + jx, -1500, gx + jx, 470, "residential"); }
        for (var gy = -1440; gy <= 440; gy += 120) { var jy = Math.round((hash01("gy" + gy) - 0.5) * 50); street(-1500, gy + jy, 1500, gy + jy, "residential"); }
        // îlots bâtis : rectangles entre les rues, taille et présence pseudo-aléatoires
        for (var bx = -1470; bx < 1470; bx += 60) {
          for (var by = -1470; by < 450; by += 60) {
            var h = hash01(bx + ":" + by);
            if (h < 0.42) continue;
            var w = 18 + Math.round(h * 26), hh = 16 + Math.round(hash01(by + ":" + bx) * 28);
            buildings.push([bx + 6 + Math.round(hash01("o" + bx + by) * 14), by + 6 + Math.round(hash01("p" + bx + by) * 14), w, hh]);
          }
        }
        parks = [
          { pts: [[-470, -80], [-330, -80], [-330, 50], [-470, 50]], color: INTRO_OSM.park },
          { pts: [[90, -220], [230, -220], [230, -140], [90, -140]], color: INTRO_OSM.grass },
          { pts: [[-120, 260], [40, 260], [40, 400], [-120, 400]], color: INTRO_OSM.park },
          { pts: [[-700, -600], [-560, -600], [-560, -420], [-700, -420]], color: INTRO_OSM.grass },
          { pts: [[400, -680], [580, -680], [580, -560], [400, -560]], color: INTRO_OSM.park }
        ];
        sea = [[-1600, 500], [-1200, 530], [-900, 520], [-650, 486], [-350, 516], [0, 496], [300, 528], [640, 484], [900, 512], [1200, 490], [1600, 520], [1600, 1600], [-1600, 1600]];
      }

      function layout() {
        if (!root) return;
        W = root.clientWidth || window.innerWidth;
        H = root.clientHeight || window.innerHeight;
        compact = W > H && H < 560;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        base = (Math.min(W, H) / 1000) * (W > H ? 1.18 : 1);
        [tiles, overlay].forEach(function (c) {
          if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
        });
        tileCache.key = "";
        sheetH = 0;
        var lw = W > H ? Math.min(W * 0.52, H * 0.6 / INTRO_LOGO_RATIO, 640) : Math.min(W * 0.8, 520);
        logo.w = lw; logo.h = lw * INTRO_LOGO_RATIO;
        logo.x = (W - logo.w) / 2; logo.y = H * 0.47 - logo.h / 2;
        pinDot.x = logo.x + logo.w * INTRO_PIN_DOT.fx;
        pinDot.y = logo.y + logo.h * INTRO_PIN_DOT.fy;
        pinDot.fx = pinDot.x / W; pinDot.fy = pinDot.y / H;
        st(logoBox, "left", fx(logo.x) + "px"); st(logoBox, "top", fx(logo.y) + "px");
        st(logoBox, "width", fx(logo.w) + "px"); st(logoBox, "height", fx(logo.h) + "px");
        st(logoBox, "transformOrigin", (INTRO_PIN_DOT.fx * 100) + "% " + (INTRO_PIN_DOT.fy * 100) + "%");
        // Largeur du popup telle que Leaflet la mesure (_updateLayout) : contenu + bordures du wrapper.
        if (popup) {
          var was = popup.style.visibility;
          popup.style.visibility = "hidden";
          var w = popup.offsetWidth;
          if (w > 0) popupW = w;
          if (unfold) { var uh = unfold.style.height; unfold.style.height = ""; unfoldH = unfold.offsetHeight || unfoldH; unfold.style.height = uh; unfold.__mbfStyle = null; }
          popup.style.visibility = was;
          popup.__mbfStyle = null;
        }
      }

      /* ---------- modèle : positions dans le temps ---------- */
      function vehicleDist(v, t) {
        var d = v.d0, prev = v.at, speed = v.profile[0][1];
        if (t <= v.at) return d;
        for (var i = 1; i <= v.profile.length; i++) {
          var next = i < v.profile.length ? Math.max(v.profile[i][0], prev) : t;
          var until = Math.min(next, t);
          if (until > prev) d += v.dir * speed * (until - prev);
          if (t <= next) break;
          prev = next;
          speed = v.profile[i][1];
        }
        return Math.max(0, Math.min(v.route.length, d));
      }
      function vehiclePos(v, t) {
        var p = v.route.pointAt(vehicleDist(v, t));
        if (v.dir < 0) p.a += Math.PI;
        return p;
      }
      function heroPos(t) { return vehiclePos(vehicles[0], t); }
      function follow(z, ax, ay) { return function (t) { var h = heroPos(t); return { cx: h.x, cy: h.y, z: z, ax: ax, ay: ay }; }; }

      // Caméra virtuelle « stabilisée » : une cible (centre, zoom, ancrage écran) décrite par
      // paliers et rampes, suivie par un ressort à amortissement critique intégré à pas fixe
      // depuis t = 0. Le résultat ne dépend que de t (synchro audio, seek) et garantit la
      // continuité de position, de vitesse et d'échelle entre les séquences : aucune rupture
      // de cadrage, et un léger retard naturel lorsque la caméra suit le véhicule.
      function camTarget(t) {
        var h, z, cx, cy, ax, ay, p;
        var popupAy = compact ? 0.9 : 0.62, sheetAx = compact ? 0.2 : 0.5, sheetAy = compact ? 0.5 : 0.4;
        if (t < 5.3) {
          // ouverture : un seul rapproché continu, du point de position à la ville
          p = seg(t, 0, 5.3, easeInOutSine);
          cx = 0; cy = 20; z = lerp(3.4, 1.05, p); ax = 0.5; ay = 0.5;
        } else if (t < cues.card) {
          // suivi du véhicule hero jusqu'au hub, rapproché progressif
          h = heroPos(t); p = seg(t, 5.3, 5.9, easeInOutSine);
          cx = lerp(0, h.x, p); cy = lerp(20, h.y, p); z = lerp(1.05, 1.45, seg(t, 5.3, 7.0, easeInOutSine)); ax = 0.5; ay = 0.5;
        } else if (t < cues.impact - 0.55) {
          // fiche véhicule : rapproché, le véhicule descend pour laisser la place au popup
          h = heroPos(t); p = seg(t, cues.card, cues.card + 1.3, easeInOutSine);
          cx = h.x; cy = h.y; z = lerp(1.45, 2.6, p); ax = 0.5; ay = lerp(0.5, popupAy, p);
        } else if (t < cues.peak - 0.15) {
          // bottom sheet : le véhicule remonte au-dessus de la feuille (à sa gauche en paysage compact)
          h = heroPos(t); p = seg(t, cues.impact - 0.55, cues.impact + 0.3, easeInOutSine);
          cx = h.x; cy = h.y; z = 2.6; ax = lerp(0.5, sheetAx, p); ay = lerp(popupAy, sheetAy, p);
        } else {
          // convergence : recul vers le point du pin du logo
          h = heroPos(t); p = seg(t, cues.peak - 0.15, cues.peak + 0.15, easeInOutSine);
          cx = lerp(h.x, hub.x, p); cy = lerp(h.y, hub.y, p); z = 0.7; ax = lerp(sheetAx, pinDot.fx, p); ay = lerp(sheetAy, pinDot.fy, p);
        }
        return [cx, cy, Math.log(z), ax, ay];
      }
      var CAM_DT = 1 / 120;
      var camSim = { t: -1, x: null, v: null };
      function camera(t) {
        if (camSim.t < 0 || t < camSim.t) { camSim.t = 0; camSim.x = camTarget(0); camSim.v = [0, 0, 0, 0, 0]; }
        var x = camSim.x, v = camSim.v;
        while (camSim.t + CAM_DT <= t) {
          camSim.t += CAM_DT;
          var tg = camTarget(camSim.t), wz = camSim.t >= cues.peak - 0.15 ? 5.2 : 4.2;
          for (var i = 0; i < 5; i++) {
            var w = i === 2 ? wz : 5.5, a = w * w * (tg[i] - x[i]) - 2 * w * v[i];
            v[i] += a * CAM_DT; x[i] += v[i] * CAM_DT;
          }
        }
        var cam = { cx: x[0], cy: x[1], z: Math.exp(x[2]), ax: x[3], ay: x[4] };
        cam.s = cam.z * base;
        // profondeur : légère perspective à l'ouverture, puis pendant le recul de la convergence
        cam.tilt = 9 * (1 - seg(t, 0, 2.8, easeInOutSine)) + 6 * bump(seg(t, cues.peak, cues.gather + 0.5));
        return cam;
      }
      // Convergence vers le hub : trajectoire incurvée (Bézier quadratique, courbure signée par
      // la graine), départs échelonnés et arrivées groupées juste avant « gather ».
      function convergePath(x, y, seed, t) {
        var start = cues.converge + seed * 0.16, arrive = cues.gather - 0.06 + seed * 0.1;
        var p = seg(t, start, arrive, easeInOutQuart);
        if (p <= 0) return { x: x, y: y, p: 0, arrive: arrive };
        var dx = hub.x - x, dy = hub.y - y, d = Math.hypot(dx, dy) || 1;
        var bow = (seed - 0.5) * 0.55 * d;
        var cx = x + dx * 0.5 - dy / d * bow, cy = y + dy * 0.5 + dx / d * bow, q = 1 - p;
        return { x: q * q * x + 2 * q * p * cx + p * p * hub.x, y: q * q * y + 2 * q * p * cy + p * p * hub.y, p: p, arrive: arrive };
      }
      function toScreen(cam, x, y) { return { x: cam.ax * W + (x - cam.cx) * cam.s, y: cam.ay * H + (y - cam.cy) * cam.s }; }

      /* ---------- fond de carte (canvas « tuiles », style OSM) ---------- */
      function renderTiles(t, cam) {
        var reveal = seg(t, cues.streets, cues.streets + 2.6, easeOutCubic);
        var mapFade = 1 - seg(t, cues.converge, cues.gather - 0.1, easeInCubic);
        var alpha = seg(t, cues.streets, cues.streets + 0.6) * mapFade;
        var key = [fx(cam.cx), fx(cam.cy), fx(cam.s), fx(cam.ax), fx(cam.ay), fx(reveal), fx(alpha)].join("|");
        if (key === tileCache.key) return;
        tileCache.key = key;
        tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        tctx.clearRect(0, 0, W, H);
        if (alpha <= 0) return;
        tctx.globalAlpha = alpha;
        tctx.save();
        tctx.translate(cam.ax * W - cam.cx * cam.s, cam.ay * H - cam.cy * cam.s);
        tctx.scale(cam.s, cam.s);
        tctx.fillStyle = INTRO_OSM.land;
        tctx.fillRect(-3000, -3000, 6000, 6000);
        tctx.fillStyle = INTRO_OSM.water;
        tctx.beginPath();
        sea.forEach(function (p, i) { i ? tctx.lineTo(p[0], p[1]) : tctx.moveTo(p[0], p[1]); });
        tctx.closePath(); tctx.fill();
        parks.forEach(function (park) {
          tctx.fillStyle = park.color;
          tctx.beginPath();
          park.pts.forEach(function (p, i) { i ? tctx.lineTo(p[0], p[1]) : tctx.moveTo(p[0], p[1]); });
          tctx.closePath(); tctx.fill();
        });
        tctx.fillStyle = INTRO_OSM.building;
        tctx.strokeStyle = INTRO_OSM.buildingLine;
        tctx.lineWidth = 0.8 / cam.s;
        for (var b = 0; b < buildings.length; b++) {
          var bb = buildings[b];
          tctx.fillRect(bb[0], bb[1], bb[2], bb[3]);
          if (cam.s > 1.3) tctx.strokeRect(bb[0], bb[1], bb[2], bb[3]);
        }
        tctx.lineCap = "round"; tctx.lineJoin = "round";
        var kinds = [["residential", 5, INTRO_OSM.residentialCasing, INTRO_OSM.residential], ["tertiary", 8, INTRO_OSM.tertiaryCasing, INTRO_OSM.tertiary], ["secondary", 11, INTRO_OSM.secondaryCasing, INTRO_OSM.secondary]];
        for (var k = 0; k < kinds.length; k++) {
          var kind = kinds[k];
          for (var pass = 0; pass < 2; pass++) {
            tctx.lineWidth = pass ? kind[1] : kind[1] + 1.6;
            tctx.strokeStyle = pass ? kind[3] : kind[2];
            tctx.beginPath();
            for (var i = 0; i < streets.length; i++) {
              var s = streets[i];
              if (s.kind !== kind[0]) continue;
              tctx.moveTo(s.x1, s.y1); tctx.lineTo(s.x2, s.y2);
            }
            tctx.stroke();
          }
        }
        tctx.restore();
        // matérialisation : disque qui s'étend depuis le point de départ
        if (reveal < 1) {
          var hs = toScreen(cam, hub.x, hub.y);
          var radius = reveal * Math.hypot(W, H) * 1.05 + 20;
          var grad = tctx.createRadialGradient(hs.x, hs.y, Math.max(0, radius - 160), hs.x, hs.y, radius);
          grad.addColorStop(0, "rgba(0,0,0,1)"); grad.addColorStop(1, "rgba(0,0,0,0)");
          tctx.globalCompositeOperation = "destination-in";
          tctx.globalAlpha = 1;
          tctx.fillStyle = grad;
          tctx.fillRect(0, 0, W, H);
          tctx.globalCompositeOperation = "source-over";
        }
        tctx.globalAlpha = 1;
      }

      /* ---------- calque vectoriel (tracés, arrêts, position) ---------- */
      function drawStop(sx, sy, k, alpha) {
        // L.circleMarker : rayon 4, remplissage #fff, contour rgba(0,0,0,.55) épaisseur 1,5
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(sx, sy, 4 * k, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.stroke();
      }
      function drawLocationDot(sx, sy, k, alpha, ringR, ringA) {
        // marqueur de position : 18 px #4A90E2, bordure blanche 3 px, halo pulsé rgba(74,144,226,.25)
        ctx.save();
        ctx.globalAlpha = alpha;
        if (ringA > 0) {
          ctx.beginPath(); ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(74,144,226," + (0.25 * ringA) + ")"; ctx.fill();
        }
        ctx.beginPath(); ctx.arc(sx, sy, 9 * k, 0, Math.PI * 2);
        ctx.shadowColor = "rgba(0,0,0,0.4)"; ctx.shadowBlur = 6;
        ctx.fillStyle = "#4A90E2"; ctx.fill();
        ctx.shadowBlur = 0;
        ctx.lineWidth = 3 * k; ctx.strokeStyle = "#ffffff"; ctx.stroke();
        ctx.restore();
      }
      function strokePartial(route, d0, d1) {
        if (d1 <= d0) return;
        var pts = route.points, cum = route.cum, p = route.pointAt(d0);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        for (var i = 0; i < pts.length; i++) {
          if (cum[i] <= d0) continue;
          if (cum[i] >= d1) break;
          ctx.lineTo(pts[i][0], pts[i][1]);
        }
        p = route.pointAt(d1);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }

      function renderOverlay(t, cam) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        var converge = seg(t, cues.converge, cues.gather, easeInOutQuart);
        var mapFade = 1 - seg(t, cues.converge, cues.gather - 0.1, easeInCubic);
        // --- tracés des lignes (L.polyline : épaisseur 6, opacité 0,7, pointillés 5/5, bouts ronds) ---
        ctx.save();
        ctx.translate(cam.ax * W - cam.cx * cam.s, cam.ay * H - cam.cy * cam.s);
        ctx.scale(cam.s, cam.s);
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.lineWidth = 6 / cam.s;
        ctx.setLineDash([5 / cam.s, 5 / cam.s]);
        for (var r = 0; r < routes.length; r++) {
          var route = routes[r];
          var prog = seg(t, route.start, route.start + route.drawDur, easeInOutCubic);
          if (prog <= 0) continue;
          var d0 = 0, d1 = prog * route.length;
          if (converge > 0) {
            // les tracés se rétractent le long de leur propre géométrie vers le hub
            var keep = 1 - seg(converge, r * 0.04, 1, easeInOutCubic);
            d0 = route.hubD - keep * route.hubD;
            d1 = route.hubD + keep * (d1 - route.hubD);
          }
          ctx.globalAlpha = 0.7 * (converge > 0 ? 1 - seg(converge, 0.6, 1, easeInCubic) : 1);
          ctx.strokeStyle = route.color;
          strokePartial(route, d0, d1);
        }
        ctx.setLineDash([]);
        ctx.restore();
        // --- arrêts : apparition à ressort sur le temps fort, puis convergence en courbe ---
        var energy = 0;
        for (var k = 0; k < stops.length; k++) {
          var stop = stops[k];
          var ap = springSnap(seg(t, stop.at, stop.at + 0.42));
          if (ap <= 0) continue;
          var path = converge > 0 ? convergePath(stop.x, stop.y, stop.seed, t) : { x: stop.x, y: stop.y, p: 0 };
          var sp = toScreen(cam, path.x, path.y);
          var ring = seg(t, stop.at, stop.at + 0.55);
          var fade = (1 - seg(path.p, 0.8, 1)) * mapFade;
          if (converge > 0) energy += bump(seg(t, path.arrive - 0.06, path.arrive + 0.26));
          if (ring < 1) {
            ctx.globalAlpha = (1 - ring) * 0.6;
            ctx.beginPath(); ctx.arc(sp.x, sp.y, 4 + 16 * easeOutQuint(ring), 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.5; ctx.stroke();
          }
          drawStop(sp.x, sp.y, ap * (1 - 0.6 * path.p), fade);
        }
        for (var m = 0; m < markers.length; m++) {
          var mk = markers[m];
          if (converge > 0) energy += bump(seg(t, cues.gather - 0.06 + mk.seed * 0.1 - 0.06, cues.gather - 0.06 + mk.seed * 0.1 + 0.26));
        }
        // --- point de position (séquence 1) ---
        var hs = toScreen(cam, hub.x, hub.y);
        var dotIn = springSnap(seg(t, cues.dot, cues.dot + 0.5));
        var dotOut = seg(t, cues.streets, cues.streets + 0.5, easeInOutCubic);
        if (dotIn > 0 && dotOut < 1) {
          var ringR = 0, ringA = 0;
          [cues.hit1, cues.pulse1, cues.pulse2, cues.pulse3].forEach(function (at, idx) {
            var pp = seg(t, at, at + 0.9);
            if (pp > 0 && pp < 1) {
              ctx.globalAlpha = (1 - pp) * (idx === 0 ? 0.9 : 0.6);
              ctx.beginPath(); ctx.arc(hs.x, hs.y, 10 + (idx === 0 ? 70 : 46) * easeOutQuint(pp), 0, Math.PI * 2);
              ctx.strokeStyle = "rgba(74,144,226,1)"; ctx.lineWidth = 2; ctx.stroke();
              if (pp < 0.3) { ringR = 10 + 14 * pp; ringA = 1 - pp / 0.3; }
            }
          });
          var breathe = 1 + 0.05 * Math.sin((t - cues.dot) * 5.5);
          var kick = 0.12 * (hit(seg(t, cues.hit1, cues.hit1 + 0.5)) + hit(seg(t, cues.pulse1, cues.pulse1 + 0.5)) + hit(seg(t, cues.pulse2, cues.pulse2 + 0.5)) + hit(seg(t, cues.pulse3, cues.pulse3 + 0.5)));
          drawLocationDot(hs.x, hs.y, dotIn * (breathe + kick) * (1 - 0.35 * dotOut), 1 - dotOut, ringR || 15, ringA || 0.6 + 0.4 * Math.sin((t - cues.dot) * 3.1));
        }
        // --- point de convergence (séquence 5) : grossit à chaque arrivée, puis devient le pin ---
        var gatherIn = springSnap(seg(t, cues.converge + 0.15, cues.converge + 0.6));
        var gatherOut = seg(t, cues.pinRise, cues.pinRise + 0.22, easeInCubic);
        if (gatherIn > 0 && gatherOut < 1) {
          var burst = seg(t, cues.gather, cues.gather + 0.8);
          if (burst > 0 && burst < 1) {
            ctx.globalAlpha = (1 - burst) * 0.8;
            ctx.beginPath(); ctx.arc(hs.x, hs.y, 12 + 90 * easeOutQuint(burst), 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(74,144,226,1)"; ctx.lineWidth = 2; ctx.stroke();
          }
          var mass = 1 + 0.35 * Math.min(1, energy * 0.6) + 0.5 * springSnap(seg(t, cues.gather, cues.gather + 0.4));
          drawLocationDot(hs.x, hs.y, gatherIn * mass * (1 + 0.5 * gatherOut), 1 - gatherOut, 0, 0);
        }
        ctx.globalAlpha = 1;
      }

      /* ---------- marqueurs véhicules (DOM, balisage vehicleIcon) ---------- */
      function renderMarkers(t, cam) {
        var converge = t >= cues.converge;
        for (var i = 0; i < markers.length; i++) {
          var v = markers[i];
          var vp = seg(t, v.at, v.at + 0.45);
          // opacité 0 en plus de visibility : le balisage vehicleIcon porte des descendants « visible »
          // (un saut de timeline ne doit pas laisser un marqueur figé à l'écran)
          if (vp <= 0) { st(v.el, "visibility", "hidden"); st(v.el, "opacity", "0"); continue; }
          var pos = vehiclePos(v, t);
          var path = converge ? convergePath(pos.x, pos.y, v.seed, t) : { x: pos.x, y: pos.y, p: 0 };
          var alpha = Math.min(1, vp * 3) * (1 - seg(path.p, 0.8, 1));
          if (alpha <= 0) { st(v.el, "visibility", "hidden"); st(v.el, "opacity", "0"); continue; }
          var s = toScreen(cam, path.x, path.y);
          // entrée à ressort depuis 50 %, impulsion de sélection du hero à l'ouverture de la fiche,
          // rétrécissement en approchant du point de convergence
          var scale = lerp(0.5, 1, springSnap(vp)) * (1 - 0.65 * path.p);
          if (i === 0) scale *= 1 + 0.32 * hit(seg(t, cues.card - 0.04, cues.card + 0.5));
          st(v.el, "visibility", "visible");
          if (translateMode) {
            // placeVehicleIcon (logic.js) : propriété translate, la pulsation garde transform
            st(v.el, "translate", fx(s.x) + "px " + fx(s.y) + "px");
            st(v.el, "scale", Math.abs(scale - 1) < 0.002 ? "" : fx(scale));
          } else {
            st(v.el, "transform", "translate3d(" + fx(s.x) + "px," + fx(s.y) + "px,0)" + (Math.abs(scale - 1) < 0.002 ? "" : " scale(" + fx(scale) + ")"));
          }
          st(v.el, "opacity", fx(alpha));
          st(v.el, "zIndex", String(Math.round(s.y)));
          // rotate(bearing − 90°) comme updateVehicleBearing : ici l'angle écran du déplacement
          st(v.arrow, "transform", "rotate(" + fx(pos.a * 180 / Math.PI) + "deg)");
        }
      }

      /* ---------- rendu interface ---------- */
      function filt(blur) {
        var f = [];
        if (!dark) f.push("invert(1)");
        if (blur > 0.01) f.push("blur(" + fx(blur) + "px)");
        return f.length ? f.join(" ") : "none";
      }
      function renderReveals(t) {
        for (var i = 0; i < reveals.length; i++) {
          var r = reveals[i], at = cues[r.cue] + r.delay;
          var raw = seg(t, at, at + r.dur);
          var o = easeOutCubic(seg(raw, 0, 0.55));
          st(r.el, "opacity", raw >= 1 ? "" : fx(o * r.base));
          if (r.pop) {
            var k = lerp(0.82, 1, springSnap(raw));
            st(r.el, "transform", raw >= 1 ? "none" : "scale(" + fx(k) + ")");
          } else {
            var p = springSoft(raw);
            st(r.el, "transform", raw >= 1 ? "none" : "translateY(" + fx((1 - p) * 9) + "px)");
          }
        }
      }
      function setClass(el, name, on) {
        var cache = el.__mbfClass || (el.__mbfClass = {});
        if (cache[name] === on) return;
        cache[name] = on;
        el.classList.toggle(name, on);
      }
      function renderUI(t, cam) {
        // profondeur subtile (perspective) sur la carte et ses marqueurs
        var tilt = cam.tilt > 0.01 ? "perspective(1200px) rotateX(" + fx(cam.tilt) + "deg)" : "none";
        st(mapBox, "transform", tilt);
        st(markersBox, "transform", tilt);
        renderMarkers(t, cam);

        // fiche véhicule : popup Leaflet ancré au véhicule (popupAnchor [0,−5], offset [0,7]).
        // Elle émerge du marqueur (origine à la pointe) par ressort, puis se replie vers lui
        // quand la feuille arrive — même géométrie et même balisage que L.Popup.
        var openP = springSoft(seg(t, cues.card, cues.card + 0.55));
        var closeP = seg(t, cues.impact - 0.12, cues.impact + 0.1, easeInCubic);
        if (openP > 0 && closeP < 1) {
          var hp = heroPos(t), hs = toScreen(cam, hp.x, hp.y);
          var k = lerp(0.3, 1, openP) * (1 - 0.15 * closeP), dy = (1 - openP) * 10 + closeP * 16;
          st(popup, "left", fx(-Math.round(popupW / 2)) + "px");
          st(popup, "transform", "translate3d(" + fx(hs.x) + "px," + fx(hs.y - 5 + dy) + "px,0) scale(" + fx(k) + ")");
          st(popup, "opacity", fx(easeOutCubic(seg(t, cues.card, cues.card + 0.22)) * (1 - closeP)));
          st(popup, "filter", closeP > 0 ? "blur(" + fx(4 * closeP) + "px)" : "none");
          st(popup, "visibility", "visible");
          // la section des arrêts se déplie depuis le bas de la fiche (la fiche grandit vers le haut)
          var uf = springSoft(seg(t, cues.cardDir - 0.06, cues.cardDir + 0.55));
          st(unfold, "height", uf >= 1 ? "" : fx(unfoldH * uf) + "px");
          st(unfold, "overflow", uf >= 1 ? "" : "hidden");
        } else {
          st(popup, "visibility", "hidden");
        }

        // bottom sheet : monte (repliée, tuiles) et se pose exactement sur l'impact, se déplie
        // (classes réelles bs-collapsed / bs-expanded), puis redescend au point culminant
        var expanded = t >= cues.tiles;
        var wasExpanded = sheet.__mbfClass && sheet.__mbfClass["bs-expanded"];
        setClass(sheet, "bs-expanded", expanded); setClass(sheet, "bs-collapsed", !expanded);
        var sheetIn = springHeavy(seg(t, cues.impact - 0.52, cues.impact + 0.3));
        var sheetOut = seg(t, cues.peak, cues.peak + 0.42, easeInCubic);
        if (sheetIn > 0 && sheetOut < 1) {
          if (!sheetH || wasExpanded !== expanded) sheetH = sheet.offsetHeight || H * 0.4;
          var sy = ((1 - sheetIn) * 1.05 + sheetOut * 0.75) * sheetH;
          st(sheetSlot, "transform", "translateY(" + fx(sy) + "px)" + (sheetOut > 0 ? " scale(" + fx(1 - 0.04 * sheetOut) + ")" : ""));
          st(sheetSlot, "opacity", fx(Math.min(1, sheetIn * 2.5) * (1 - sheetOut)));
          st(sheetSlot, "visibility", "visible");
        } else {
          st(sheetSlot, "visibility", "hidden");
        }
        renderReveals(t);

        // logo : le pin naît du point de convergence (élément partagé : il part de la position
        // écran du point, qui rejoint celle du pin pendant que la caméra finit son recul)
        var pinP = springSoft(seg(t, cues.pinRise, cues.pinLand));
        var land = hit(seg(t, cues.pinLand, cues.pinLand + 0.5));
        var hubS = toScreen(cam, hub.x, hub.y);
        var pinScale = lerp(0.12, 1, pinP) * (1 + 0.06 * land);
        var pinDx = (hubS.x - pinDot.x) * (1 - pinP), pinDy = (hubS.y - pinDot.y) * (1 - pinP);
        st(parts.pin, "opacity", fx(easeOutCubic(seg(pinP, 0, 0.5))));
        st(parts.pin, "transform", pinP >= 1 && land <= 0 ? "none" : "translate(" + fx(pinDx) + "px," + fx(pinDy) + "px) scale(" + fx(pinScale) + ")");
        st(parts.pin, "filter", filt((1 - pinP) * 3));
        [["my", cues.wordMy], ["bus", cues.wordBus], ["finder", cues.wordFinder]].forEach(function (w) {
          var raw = seg(t, w[1], w[1] + 0.55), p = springSoft(raw);
          var el = parts[w[0]];
          st(el, "opacity", fx(easeOutCubic(seg(raw, 0, 0.5))));
          st(el, "transform", raw >= 1 ? "none" : "translateY(" + fx((1 - p) * 10) + "px)");
          st(el, "filter", filt((1 - p) * 5));
          var wipe = seg(t, w[1], w[1] + 0.65, easeOutQuint);
          var mask = wipe >= 1 ? "none" : "linear-gradient(100deg, #000 " + fx(wipe * 130 - 10) + "%, transparent " + fx(wipe * 130 + 12) + "%)";
          st(el, "webkitMaskImage", mask); st(el, "maskImage", mask);
        });
        var sh = seg(t, cues.shine, cues.shine + 0.75, easeInOutSine);
        st(shine, "opacity", sh > 0 && sh < 1 ? "1" : "0");
        st(shine, "backgroundPosition", fx((1 - sh) * 100) + "% 0");
        // accents : impulsion sur « final », deux clignements, puis départ vers la bienvenue
        var punch = 0.03 * hit(seg(t, cues.final, cues.final + 0.55)) + 0.012 * (hit(seg(t, cues.blink1, cues.blink1 + 0.4)) + hit(seg(t, cues.blink2, cues.blink2 + 0.4)));
        var leave = seg(t, cues.handover - 0.4, cues.handover + 0.25, easeInOutSine);
        st(logoBox, "transform", "translateY(" + fx(-H * 0.03 * leave) + "px) scale(" + fx((1 + punch) * lerp(1, 0.95, leave)) + ")");
        st(logoBox, "opacity", fx(1 - seg(t, cues.handover - 0.3, cues.handover + 0.2, easeInOutSine)));
        var glowA = 0.9 * seg(t, cues.final, cues.final + 0.3) * (1 - seg(t, cues.drop + 0.1, cues.handover - 0.2, easeInOutSine)) + 0.35 * seg(t, cues.pinLand, cues.pinLand + 0.5) * (1 - seg(t, cues.final, cues.final + 0.2));
        st(glow, "opacity", fx(glowA));
        var fl = seg(t, cues.pinLand, cues.pinLand + 0.55);
        st(flash, "opacity", fx((dark ? 0.16 : 0.5) * (1 - easeOutQuint(fl)) * (fl > 0 ? 1 : 0)));
        // anneaux HTML au point du pin
        [[cues.pinLand, 1.0, 260, 0.9], [cues.blink1, 0.6, 90, 0.55], [cues.blink2, 0.6, 90, 0.55]].forEach(function (rg, i) {
          var p = seg(t, rg[0], rg[0] + rg[1]);
          var el = rings[i];
          if (p <= 0 || p >= 1) { st(el, "opacity", "0"); return; }
          var size = 12 + rg[2] * easeOutQuint(p);
          st(el, "left", fx(pinDot.x) + "px"); st(el, "top", fx(pinDot.y) + "px");
          st(el, "transform", "translate(-50%,-50%) scale(" + fx(size / 40) + ")");
          st(el, "opacity", fx(rg[3] * (1 - p)));
        });
        // passation continue : le fond rejoint le blanc de la carte « Bienvenue » avant que la
        // vue n'apparaisse ; l'intro ne laisse alors qu'un fondu blanc → blanc
        st(veil, "opacity", fx(seg(t, cues.handover - 0.5, cues.handover + 0.2, easeInOutSine)));
      }

      function renderReduced(t) {
        var p = seg(t, 0.1, 1.1, easeOutCubic);
        ["pin", "my", "bus", "finder"].forEach(function (name) {
          st(parts[name], "opacity", fx(p));
          st(parts[name], "filter", filt((1 - p) * 6));
        });
        st(logoBox, "opacity", fx(1 - seg(t, 2.5, 3.1)));
        st(bg, "opacity", fx(1 - seg(t, 2.4, 3.1)));
      }

      function render(t) {
        if (reduced) { renderReduced(t); return; }
        var cam = camera(t);
        if (t < cues.gather + 0.6) { renderTiles(t, cam); renderOverlay(t, cam); }
        else if (state.lastT < cues.gather + 0.6) {
          tctx.setTransform(dpr, 0, 0, dpr, 0, 0); tctx.clearRect(0, 0, W, H); tileCache.key = "";
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
        }
        renderUI(t, cam);
      }

      function updateHud(t) {
        var now = performance.now();
        frames++;
        if (now - fpsAt > 500) { fps = Math.round(frames * 1000 / (now - fpsAt)); frames = 0; fpsAt = now; }
        if (now - hudAt < 100) return;
        hudAt = now;
        var last = null, next = null;
        Object.keys(cues).forEach(function (k) {
          var v = cues[k];
          if (v <= t && (!last || v > cues[last])) last = k;
          if (v > t && (!next || v < cues[next])) next = k;
        });
        hud.textContent = "t " + t.toFixed(3) + " s   " + fps + " fps   " + clock.mode + (clock.paused ? " (pause)" : "") + "   audio: " + state.audio + (joinedAt >= 0 ? " @" + joinedAt.toFixed(2) + "s" : "") + (joinHandler ? " (geste → son)" : "") +
          "\ncue ← " + (last ? last + " @" + cues[last].toFixed(3) : "-") + "   → " + (next ? next + " @" + cues[next].toFixed(3) : "-") +
          "\nespace pause · ←/→ ±0,25 s · ,/. ±0,05 s · Home début";
      }

      function loop() {
        raf = window.requestAnimationFrame(loop);
        var t;
        try {
          t = clock.now();
          if (clock.mode === "audio" && !clock.paused && state.started) {
            if (audio.ended || audio.paused) {
              diag(debug, audio.ended ? "fin de piste" : "pause inattendue", { t: t });
              clock.startSilent(t);
            } else if (performance.now() - clock.lastWall > 1500) {
              // la position audio n'avance plus depuis 1,5 s : on continue sans le son
              state.audio = "stalled";
              console.warn("[MBF intro audio] " + describeFailure("stalled"), audioSnapshot());
              try { audio.pause(); } catch (e) { }
              clock.startSilent(t);
            }
          }
          var endAt = reduced ? 3.15 : cues.end;
          var handAt = reduced ? 2.45 : cues.handover;
          if (t >= handAt && !state.handedOver) handOver("complete");
          render(t);
          state.lastT = t;
          if (debug) updateHud(t);
          if (t >= endAt) finish("complete");
        } catch (error) {
          console.warn("[MBF] Intro interrompue :", error);
          finish("error");
        }
      }

      function handOver(reason) {
        if (state.handedOver) return;
        state.handedOver = true;
        state.reason = reason;
        markSeen();
        handoverResolve(api);
      }

      // Appelé par la vue de bienvenue une fois affichée : libère l'intro.
      function dismiss() {
        if (state.dismissed) return;
        state.dismissed = true;
        if (!state.finished) return; // lecture normale : la timeline gère le fondu jusqu'à cues.end
        if (root) {
          root.classList.add("mbf-intro-fade");
          window.setTimeout(destroy, 480);
        }
      }

      function finish(reason) {
        if (state.finished) return;
        state.finished = true;
        state.reason = reason;
        window.cancelAnimationFrame(raf);
        window.clearTimeout(watchdog);
        removeJoin();
        if (gate && gateState === "open") { gateState = "closed"; goBtn.removeEventListener("click", onGo); document.removeEventListener("keydown", onGoKey, true); gate.hidden = true; }
        if (audio) { try { audio.pause(); } catch (e) { } }
        if (reason !== "complete" && stage) {
          stage.classList.add("mbf-intro-out");
          if (logoBox) { logoBox.style.transition = "opacity 0.25s ease"; logoBox.style.opacity = "0"; }
        }
        handOver(reason);
        if (reason === "complete" || state.dismissed) {
          if (root) root.classList.add("mbf-intro-fade");
          window.setTimeout(destroy, reason === "complete" ? 60 : 480);
        }
        doneResolve(reason);
      }

      function destroy() {
        window.removeEventListener("resize", resizeHandler);
        window.removeEventListener("orientationchange", resizeHandler);
        document.removeEventListener("keydown", keyHandler, true);
        if (root && root.parentNode) root.parentNode.removeChild(root);
        var style = document.getElementById(INTRO_STYLE_ID);
        if (style) style.parentNode.removeChild(style);
        if (audio) {
          try { audio.pause(); audio.removeAttribute("src"); audio.load(); } catch (e) { }
          audio = null; audioReady = null;
        }
        ctx = null; tctx = null; overlay = null; tiles = null; root = null; shadow = null;
        active = null;
      }

      /* ---------- démarrage : le son et l'image partent ensemble ---------- */
      function startSilent(reason, err) {
        if (state.started) return;
        state.audio = reason;
        if (reason !== "no-audio") console.warn("[MBF intro audio] " + describeFailure(reason, err), audioSnapshot());
        diag(debug, "démarrage silencieux", reason);
        clock.startSilent(0);
        // Lecture refusée faute de geste : le premier geste pendant l'animation raccorde le son
        // à l'instant courant (même timeline, l'audio reprend la main comme horloge).
        if (audio && (reason === "autoplay-blocked" || reason === "not-engaged")) installJoin();
      }
      function installJoin() {
        if (joinHandler) return;
        joinHandler = function () { joinAudio(); };
        ["pointerdown", "touchend", "keydown", "click"].forEach(function (name) { document.addEventListener(name, joinHandler, true); });
        diag(debug, "en attente d'un geste pour raccorder le son");
      }
      function removeJoin() {
        if (!joinHandler) return;
        ["pointerdown", "touchend", "keydown", "click"].forEach(function (name) { document.removeEventListener(name, joinHandler, true); });
        joinHandler = null;
      }
      function joinAudio() {
        if (!audio || joining || state.finished || clock.mode === "audio" || clock.paused) return;
        var t = clock.now();
        if (t >= cues.handover - 0.8) { removeJoin(); return; }
        joining = true;
        var target = t + 0.06; // latence de démarrage estimée
        var onPlaying = function () {
          audio.removeEventListener("playing", onPlaying);
          if (state.finished || clock.mode === "audio") return;
          joinedAt = audio.currentTime; state.audio = "joined";
          diag(debug, "son raccordé au premier geste", { t: fx(joinedAt), méthode: "HTMLAudioElement" });
          clock.startAudio();
          removeJoin();
        };
        audio.addEventListener("playing", onPlaying);
        var p;
        try { audio.currentTime = target; p = audio.play(); diag(debug, "play() appelé dans le geste", { t: fx(target) }); } catch (e) { p = Promise.reject(e); }
        Promise.resolve(p).catch(function (err) {
          joining = false;
          audio.removeEventListener("playing", onPlaying);
          diag(debug, "raccordement refusé", err ? err.name + ": " + err.message : err);
        });
      }
      function startWithAudio() {
        if (state.started) return;
        state.audio = "playing";
        diag(debug, "lecture engagée → démarrage de la timeline");
        clock.startAudio();
      }
      function tryPlay() {
        var settled = false, timer = 0;
        function cleanup() {
          window.clearTimeout(timer);
          audio.removeEventListener("playing", onPlaying);
          audio.removeEventListener("timeupdate", onTime);
        }
        function engaged(source) {
          if (settled || state.finished) return;
          settled = true; cleanup();
          diag(debug, "lecture confirmée (" + source + ")");
          startWithAudio();
        }
        function fail(reason, err) {
          if (settled) return;
          settled = true; cleanup();
          try { audio.pause(); } catch (e) { }
          if (!state.finished) startSilent(reason, err);
        }
        var onPlaying = function () { engaged("playing"); };
        var onTime = function () { if (!audio.paused && audio.currentTime > 0) engaged("timeupdate"); };
        audio.addEventListener("playing", onPlaying);
        audio.addEventListener("timeupdate", onTime);
        timer = window.setTimeout(function () { fail("not-engaged"); }, 2500);
        var p;
        try { audio.currentTime = 0; p = audio.play(); diag(debug, "play() appelé"); } catch (e) { p = Promise.reject(e); }
        Promise.resolve(p).then(function () {
          diag(debug, "play() résolu");
          if (!audio.paused && audio.currentTime > 0) engaged("promise");
        }, function (err) {
          diag(debug, "play() rejeté", err ? err.name + ": " + err.message : err);
          fail(err && err.name === "NotAllowedError" ? "autoplay-blocked" : "play-error", err);
        });
      }
      function begin(fromGesture) {
        var wantAudio = !!(audio && audioReady && !reduced && !options.silent);
        diag(debug, "begin", { wantAudio: wantAudio, geste: !!fromGesture, reduced: reduced, dark: dark, size: W + "×" + H, méthode: wantAudio ? "HTMLAudioElement (horloge maîtresse)" : "aucune", déverrouillage: unlockState });
        probeAudioResource(debug);
        if (debug) {
          // Web Audio : état du contexte sans geste (information seulement : la politique
          // d'autoplay s'applique de la même façon qu'à HTMLAudioElement).
          try {
            var AC = window.AudioContext || window.webkitAudioContext;
            if (AC) { var actx = new AC(); diag(debug, "AudioContext", { état: actx.state }); actx.close().catch(function () { }); }
          } catch (e) { diag(debug, "AudioContext indisponible", e && e.name); }
        }
        if (!wantAudio) startSilent("no-audio");
        else if (fromGesture && !audioLoadError) {
          // Depuis « C'est parti » : play() appelé de façon synchrone dans le gestionnaire du geste
          // (WebKit n'accorde l'autorisation que dans la pile d'appels du geste) ; si le fichier
          // n'est pas encore chargé, la lecture démarre à l'arrivée des données (délai max 2,5 s).
          tryPlay();
        } else {
          Promise.race([audioReady, new Promise(function (r) { window.setTimeout(function () { r("timeout"); }, 2000); })]).then(function (ready) {
            if (state.finished || state.started) return;
            if (ready === true) tryPlay();
            else startSilent(ready === "timeout" && !audioLoadError ? "load-timeout" : "load-error");
          });
        }
        watchdog = window.setTimeout(function () { finish("watchdog"); }, ((reduced ? 3.2 : cues.end) + 6) * 1000);
        render(0);
        loop();
      }

      // Écran d'accueil : attend le geste « C'est parti ». Le clic est une activation utilisateur
      // réelle : la musique est lancée dans la foulée (politiques d'autoplay satisfaites), et la
      // timeline démarre pendant que l'écran se fond (même fond, pas de coupure).
      function openGate() {
        gateState = "open";
        gate.hidden = false;
        goBtn.addEventListener("click", onGo);
        // clavier : Entrée ou Espace lancent l'intro sans déplacer le focus (pas d'anneau de focus
        // affiché d'office au chargement) ; une touche est aussi une activation utilisateur valide
        document.addEventListener("keydown", onGoKey, true);
        window.requestAnimationFrame(function () { if (gateState === "open") gate.classList.add("is-on"); });
        if (debug && hud) hud.textContent = "écran d'accueil · en attente de « C'est parti »";
        diag(debug, "écran d'accueil affiché (en attente de « C'est parti »)");
      }
      function onGo() { gateStart("bouton"); }
      function onGoKey(event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.target === goBtn) return; // le bouton gère lui-même Entrée/Espace (click)
        event.preventDefault();
        gateStart("clavier");
      }
      function gateStart(source) {
        if (gateState !== "open" || state.finished) return;
        gateState = "leaving";
        goBtn.removeEventListener("click", onGo);
        document.removeEventListener("keydown", onGoKey, true);
        goBtn.disabled = true;
        gate.classList.add("is-leaving");
        window.setTimeout(function () { if (gate) gate.hidden = true; gateState = "closed"; }, 480);
        diag(debug, "« C'est parti » (" + source + ")", navigator.userActivation ? { hasBeenActive: navigator.userActivation.hasBeenActive, isActive: navigator.userActivation.isActive } : undefined);
        begin(true);
      }

      try {
        build();
        if (options.autostart) begin(false); else openGate();
      } catch (error) {
        console.warn("[MBF] Intro impossible :", error);
        try { finish("error"); } catch (e) { }
        if (!state.finished) { handOver("error"); doneResolve("error"); }
        try { destroy(); } catch (e) { }
      }
      return api;
    }

    if (shouldPlay()) preload();

    // Rejeu manuel (développement) : MyBusFinderWelcome.intro.play({ debug: true }).
    // Ne touche pas aux préférences de premier démarrage sauf persist: true.
    function playStandalone(options) {
      options = options || {};
      if (options.noPersist === undefined) options.noPersist = !options.persist;
      var api = play(options);
      api.handover.then(function () { api.dismiss(); });
      return api;
    }

    return { shouldPlay: shouldPlay, play: play, playStandalone: playStandalone, cues: cues, isDev: function () { return devMode; }, diagnostics: function () { return diagLog.slice(); } };
  })();

  function getLoggedInUser() {
  return new Promise(function (resolve) {
    var fb = ensureFirebase();
    if (!fb) return resolve(null);

    var done = false;
    var unsubscribe = firebase.auth().onAuthStateChanged(function (user) {
      if (done) return;
      done = true;
      unsubscribe();
      resolve(user && user.emailVerified ? user : null);
    });

    setTimeout(function () {
      if (done) return;
      done = true;
      unsubscribe();
      resolve(null);
    }, 3000);
  });
}

function applyWelcomeMode() {
  var t = isLoggedIn ? WELCOME_TEXTS.updated : WELCOME_TEXTS.new;
  HEADER_TITLES[0] = t.header;
  els.overlay.querySelector("#mbf-hero-title").textContent = t.title;
  els.overlay.querySelector("#mbf-hero-text").textContent = t.text;
}

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function injectMarkup() {
    if (document.getElementById(OVERLAY_ID)) return;
    var wrapper = document.createElement("div");
    wrapper.innerHTML = HTML.trim();
    document.body.appendChild(wrapper.firstElementChild);
  }

  function cacheElements() {
    var overlay = document.getElementById(OVERLAY_ID);
    els.overlay = overlay;
    els.steps = Array.prototype.slice.call(overlay.querySelectorAll(".mbf-step"));
    els.footers = Array.prototype.slice.call(overlay.querySelectorAll(".mbf-footer"));
    els.dots = Array.prototype.slice.call(overlay.querySelectorAll(".mbf-dot"));
    els.body = overlay.querySelector("#mbf-body");
    els.headerIcon = overlay.querySelector("#mbf-header-icon");
    els.headerTitle = overlay.querySelector("#mbf-header-title");

    els.authTabs = Array.prototype.slice.call(overlay.querySelectorAll(".mbf-auth-tab"));
    els.authPanels = Array.prototype.slice.call(overlay.querySelectorAll(".mbf-auth-panel"));
    els.signupFields = overlay.querySelector("#mbf-signup-fields");
    els.signupFirstName = overlay.querySelector("#mbf-signup-firstname");
    els.signupLastName = overlay.querySelector("#mbf-signup-lastname");
    els.signupBirthDate = overlay.querySelector("#mbf-signup-birthdate");
    els.authEmail = overlay.querySelector("#mbf-auth-email");
    els.authPassword = overlay.querySelector("#mbf-auth-password");
    els.authError = overlay.querySelector("#mbf-auth-error");
    els.authSubmit = overlay.querySelector("#mbf-auth-submit");
    els.forgotPasswordBtn = overlay.querySelector("#mbf-btn-forgot-password");

    els.profileFirstName = overlay.querySelector("#mbf-profile-firstname");
    els.profileLastName = overlay.querySelector("#mbf-profile-lastname");
    els.profileBirthDate = overlay.querySelector("#mbf-profile-birthdate");
    els.profileError = overlay.querySelector("#mbf-profile-error");

    els.verifyEmailLabel = overlay.querySelector("#mbf-verify-email");
    els.verifyError = overlay.querySelector("#mbf-verify-error");
  }

  function bindEvents() {
    els.overlay.querySelector("#mbf-btn-next").addEventListener("click", function () {
      goToStep(1);
    });
    els.overlay.querySelector("#mbf-btn-accept").addEventListener("click", function () {
      goToStep(isLoggedIn ? 3 : 2);
    });
    els.overlay.querySelector("#mbf-btn-back").addEventListener("click", function () {
      goToStep(0);
    });
    els.overlay.querySelector("#mbf-btn-auth-back").addEventListener("click", function () {
      goToStep(1);
    });

    els.overlay.querySelector("#mbf-btn-forgot-password").addEventListener("click", function () {
      var fb = ensureFirebase();
      if (!fb) return;

      var email = (els.authEmail.value || "").trim();
      setAuthError("");

      if (!email) {
        setAuthError("Merci de renseigner votre email pour réinitialiser le mot de passe.");
        return;
      }

      firebase.auth().sendPasswordResetEmail(email)
        .then(function () {
          setAuthError("Un email de réinitialisation a été envoyé à " + email + ".");
        })
        .catch(function (err) {
          setAuthError(translateAuthError(err));
        });
    });
    els.overlay.querySelector("#mbf-btn-skip").addEventListener("click", close);
    els.overlay.querySelector("#mbf-btn-donate").addEventListener("click", function () {
      window.open("https://buymeacoffee.com/becabdev", "_blank", "noopener");
    });

    els.authTabs.forEach(function (tab) {
      tab.addEventListener("click", function () {
        authMode = tab.getAttribute("data-tab");
        els.authTabs.forEach(function (t) { t.classList.toggle("is-active", t === tab); });
        els.signupFields.classList.toggle("is-visible", authMode === "signup");
        els.authSubmit.textContent = authMode === "signup" ? "Créer mon compte" : "Se connecter";
        setAuthError("");
        updateForgotPasswordVisibility();
      });
    });

    els.overlay.querySelector("#mbf-btn-google").addEventListener("click", function () {
      var fb = ensureFirebase();
      if (!fb) return;
      setAuthError("");
      var provider = new firebase.auth.GoogleAuthProvider();
      firebase.auth().signInWithPopup(provider)
        .then(function (result) {
          var user = result.user;
          var isNewUser = !!(result.additionalUserInfo && result.additionalUserInfo.isNewUser);
          if (isNewUser) {

            switchAuthPanel("profile");
            return;
          }
          checkEmailVerification(user);
        })
        .catch(function (err) { setAuthError(translateAuthError(err)); });
    });

    els.authSubmit.addEventListener("click", function () {
      var fb = ensureFirebase();
      if (!fb) return;
      setAuthError("");

      var email = (els.authEmail.value || "").trim();
      var password = els.authPassword.value || "";

      if (!email || !password) {
        setAuthError("Merci de renseigner un email et un mot de passe.");
        return;
      }

      if (authMode === "signup") {
        var firstName = (els.signupFirstName.value || "").trim();
        var lastName = (els.signupLastName.value || "").trim();
        var birthDate = els.signupBirthDate.value || "";

        if (!firstName || !lastName || !birthDate) {
          setAuthError("Merci de renseigner votre prénom, votre nom et votre date de naissance.");
          return;
        }

        firebase.auth().createUserWithEmailAndPassword(email, password)
          .then(function (result) {
            var user = result.user;
            return user.updateProfile({ displayName: firstName + " " + lastName })
              .then(function () {
                return saveUserProfile(user.uid, {
                  firstName: firstName,
                  lastName: lastName,
                  birthDate: birthDate,
                  email: email,
                  createdAt: new Date().toISOString(),
                });
              })
              .then(function () { checkEmailVerification(user); });
          })
          .catch(function (err) { setAuthError(translateAuthError(err)); });
      } else {
        firebase.auth().signInWithEmailAndPassword(email, password)
          .then(function (result) { checkEmailVerification(result.user); })
          .catch(function (err) { setAuthError(translateAuthError(err)); });
      }
    });

    els.overlay.querySelector("#mbf-btn-profile-submit").addEventListener("click", function () {
      var fb = ensureFirebase();
      if (!fb) return;
      setProfileError("");

      var user = firebase.auth().currentUser;
      if (!user) {
        setProfileError("Session expirée, merci de vous reconnecter.");
        return;
      }

      var firstName = (els.profileFirstName.value || "").trim();
      var lastName = (els.profileLastName.value || "").trim();
      var birthDate = els.profileBirthDate.value || "";

      if (!firstName || !lastName || !birthDate) {
        setProfileError("Merci de renseigner votre prénom, votre nom et votre date de naissance.");
        return;
      }

      user.updateProfile({ displayName: firstName + " " + lastName })
        .then(function () {
          return saveUserProfile(user.uid, {
            firstName: firstName,
            lastName: lastName,
            birthDate: birthDate,
            email: user.email,
            createdAt: new Date().toISOString(),
          });
        })
        .then(function () { checkEmailVerification(user); })
        .catch(function (err) { setProfileError(translateAuthError(err)); });
    });

    els.overlay.querySelector("#mbf-btn-verify-check").addEventListener("click", function () {
      var user = firebase.auth().currentUser;
      if (!user) return;
      setVerifyError("");

      user.reload().then(function () {
        if (firebase.auth().currentUser.emailVerified) {
          goToStep(3);
        } else {
          setVerifyError("On y est presque... Votre adresse n'est pas encore confirmée. Vérifiez votre boite mail (et vos spams) et réessayez.");
        }
      });
    });

    els.overlay.querySelector("#mbf-btn-verify-resend").addEventListener("click", function () {
      var user = firebase.auth().currentUser;
      if (!user) return;
      setVerifyError("");

      user.sendEmailVerification()
        .then(function () { setVerifyError("Email renvoyé !"); })
        .catch(function (err) { setVerifyError(translateAuthError(err)); });
    });
  }

  function setAuthError(message) {
    if (els.authError) els.authError.textContent = message || "";
  }

  function setProfileError(message) {
    if (els.profileError) els.profileError.textContent = message || "";
  }

  function setVerifyError(message) {
    if (els.verifyError) els.verifyError.textContent = message || "";
  }

  function switchAuthPanel(name) {
    els.authPanels.forEach(function (panel) {
      panel.classList.toggle("is-active", panel.getAttribute("data-panel") === name);
    });
    updateForgotPasswordVisibility();
  }

  function updateForgotPasswordVisibility() {
    var credentialsPanelActive = els.authPanels.some(function (panel) {
      return panel.getAttribute("data-panel") === "credentials" && panel.classList.contains("is-active");
    });
    var shouldShow = credentialsPanelActive && authMode === "login";
    els.forgotPasswordBtn.classList.toggle("is-visible", shouldShow);
  }

  function checkEmailVerification(user) {
    setAuthError("");
    if (user.emailVerified) {
      goToStep(3);
      return;
    }
    if (els.verifyEmailLabel) els.verifyEmailLabel.textContent = user.email || "";
    user.sendEmailVerification().catch(function () { });
    switchAuthPanel("verify");
  }

  function translateAuthError(err) {
    var code = err && err.code;
    var map = {
      "auth/invalid-email": "mbf/auth/invalid-email | On parle pas de Royal Mail mais d'une adresse mail 😅 Adresse email invalide.",
      "auth/user-disabled": "mbf/auth/user-disabled | Fallait pas faire l'andouille ! Ce compte a été désactivé en raison d'une violation des conditions d'utilisation.",
      "auth/user-not-found": "mbf/auth/user-not-found | Il semblerait qu'il y ait un petit trou de mémoire 😅 Aucun compte ne correspond à cet email...",
      "auth/wrong-password": "mbf/auth/wrong-password | Allez ! On va dire que c'est pas ton jour, mais le mot de passe est incorrect.",
      "auth/invalid-credential": "mbf/auth/invalid-credential | Oups ! Les identifiants fournis sont invalides.",
      "auth/email-already-in-use": "mbf/auth/email-already-in-use | Quel hasard ! Un compte existe déjà avec cet email.",
      "auth/weak-password": "mbf/auth/weak-password | Un peu plus long et ça fera le job ! Le mot de passe doit contenir au moins 6 caractères.",
      "auth/popup-closed-by-user": "mbf/auth/popup-closed-by-user | On y est allé un peu trop vite... La fenêtre Google a été fermée avant la fin de la connexion.",
      "auth/too-many-requests": "mbf/auth/too-many-requests | Eyyyy on se calme là 😂 Trop de tentatives, merci de réessayer plus tard.",
      "auth/requires-recent-login": "mbf/auth/requires-recent-login | Qu'es-ce qui se passe par là... Merci de vous reconnecter pour effectuer cette action.",
    };
    return (code && map[code]) || (err && err.message) || "Une erreur est survenue, merci de réessayer.";
  }

  function setStepInstant(index) {
    els.steps.forEach(function (step, i) {
      step.classList.toggle("is-active", i === index);
      step.classList.remove("is-leaving");
    });
    els.footers.forEach(function (footer, i) {
      footer.classList.toggle("is-active", i === index);
    });
    els.dots.forEach(function (dot, i) {
      dot.classList.toggle("is-active", i === index);
      dot.classList.toggle("is-done", i < index);
    });
    els.headerIcon.innerHTML = HEADER_ICONS[index];
    els.headerTitle.textContent = HEADER_TITLES[index];
    if (els.body) els.body.scrollTop = 0;
    current = index;
    updateForgotPasswordVisibility();
  }

  function goToStep(index) {
    if (index === current || index < 0 || index >= els.steps.length) return;

    var outgoingStep = els.steps[current];
    var incomingStep = els.steps[index];
    var outgoingFooter = els.footers[current];
    var incomingFooter = els.footers[index];

    outgoingStep.classList.remove("is-active");
    outgoingStep.classList.add("is-leaving");
    outgoingFooter.classList.remove("is-active");
    els.headerIcon.style.opacity = 0;
    els.headerTitle.style.opacity = 0;

    window.setTimeout(function () {
      outgoingStep.classList.remove("is-leaving");
      incomingStep.classList.add("is-active");
      incomingFooter.classList.add("is-active");
      if (els.body) els.body.scrollTop = 0;

      els.headerIcon.innerHTML = HEADER_ICONS[index];
      els.headerTitle.textContent = HEADER_TITLES[index];
      els.headerIcon.style.opacity = 1;
      els.headerTitle.style.opacity = 1;

      updateForgotPasswordVisibility();

      var firstButton = incomingFooter.querySelector("button");
      if (firstButton) firstButton.focus();
    }, 180);

    els.dots.forEach(function (dot, i) {
      dot.classList.toggle("is-active", i === index);
      dot.classList.toggle("is-done", i < index);
    });

    current = index;
  }

function open(options) {
  injectStyles();
  injectMarkup();
  if (!isInjected) {
    cacheElements();
    bindEvents();
    isInjected = true;
  }

  // Premier démarrage : l'intro cinématique précède la vue de bienvenue.
  // Elle tourne pendant que l'état de connexion se résout ; la vue n'apparaît
  // qu'au moment de la passation (fin de séquence ou erreur).
  var intro = null;
  if (Intro.shouldPlay()) {
    try { intro = Intro.play(options && options.intro); } catch (error) { console.warn("[MBF] Intro ignorée :", error); intro = null; }
  }

  Promise.all([getLoggedInUser(), intro ? intro.handover : null]).then(function (results) {
    isLoggedIn = !!results[0];
    applyWelcomeMode();
    setStepInstant(0);
    els.overlay.style.display = "flex";
    void els.overlay.offsetWidth;
    els.overlay.classList.add("mbf-is-open");
    document.body.style.overflow = "hidden";
    if (intro) intro.dismiss();
  });
}

  function close() {
    if (!els.overlay) return;
    els.overlay.classList.remove("mbf-is-open");
    document.body.style.overflow = "";
    window.setTimeout(function () {
      if (els.overlay) els.overlay.style.display = "none";
    }, TRANSITION_MS);
    window.localStorage.setItem(`termsconds${window.BUILD_VERSION}`, "true");
  }

  window.MyBusFinderWelcome = {
    open: open,
    close: close,
    intro: { play: Intro.playStandalone, cues: Intro.cues, shouldPlay: Intro.shouldPlay, diagnostics: Intro.diagnostics }
  };
})();
