# Bac de tickets

Le gestionnaire de tickets dit quel ticket prendre maintenant. Tu travailles sur un ticket à la fois, et tu fais un court débrief à chaque passage.

L'outil de tickets de l'entreprise reste la référence. Le bac n'y est pas connecté : tu y colles ta liste, et il garde seulement le numéro, l'intitulé et les dates.

## Ouvrir le bac

Double-clique sur `bac-tickets.html`. C'est une seule page : pas de serveur, rien à installer. Elle marche aussi hors ligne.

Le bac démarre vide. Colle ta liste de tickets pour le remplir.

## Sur un autre PC (au travail)

Une seule fois : récupère le dépôt.

```powershell
git clone https://github.com/warsiii/bac-tickets-partage.git
```

Ensuite, ouvre toujours le bac avec `ouvrir-bac.cmd` : il récupère la dernière version, puis ouvre la page. Ton fichier de tickets n'est jamais envoyé sur GitHub.

## L'extension Chrome (le bac posé sur l'outil)

Le dossier `extension/` affiche le bac dans un **panneau flottant** de taille fixe (360 × 420) sur la page de l'outil : tu le déplaces par sa barre, tu le réduis en pastille (–). Pendant que tu travailles sur un ticket, il se réduit à un petit bandeau (« Agrandir » le rouvre en entier). Il a sa propre vue : trois onglets (Maintenant, File, Bac) et le temps dans un dock en bas (Mon bac, Appel, Pause, Autre, Fin de journée).

**L'installer, une seule fois :**

1. Ouvre `chrome://extensions` (ou `edge://extensions`) et active le mode développeur.
2. Clique « Charger l'extension non empaquetée » et choisis le dossier `bac-tickets/extension`.
3. Épingle l'icône « Bac de tickets ». Sur la page de l'outil, un clic dessus affiche ou cache le panneau.
4. Dans le panneau, clique « Ouvrir le bac complet », puis « Ouvrir un fichier existant » et prends ton `bac-tickets-donnees.json`. Le panneau suit ensuite ce bac.

**Garder le panneau en changeant de page :** clique « Le garder sur ce site » (ou fais un premier scan) et accepte l'autorisation de Chrome. Le panneau revient alors tout seul à chaque page de l'outil. L'adresse de l'outil n'est écrite nulle part dans le code.

**Récupérer le bac et le passer en revue (onglet Bac) :**

- Rien ne se lance tout seul. Va sur la page de ton bac (filtrée pour tout afficher), puis clique « Récupérer mon bac ». Ceux qui n'y sont plus sont signalés. Le panneau te prévient si tu n'es pas sur la page enregistrée, ou si pile 25 tickets sont lus (« Mes tickets » s'arrête à 25).
- **Des tickets ont disparu de ton bac ?** Avant le passage, le panneau te demande pourquoi, un par un : « Clôturé », « Passation / escalade » ou « Encore à moi ». « Plus tard » passe directement au passage. Un ticket qui revient dans un scan se rouvre tout seul.
- Le **passage du bac** commence : tous les tickets ouverts, du plus ancien au plus récent. Clique un ticket : il s'ouvre dans l'onglet. Rien n'a été fait dessus, même par le collègue : « Aucune action » (il part dans « À prendre en charge »). Tu fais quelque chose dessus en 2 minutes : « Action rapide » ouvre le débrief sous le ticket. Sinon : « Suivant ». Le ticket suivant s'ouvre tout seul. « Urgent » au besoin. À la fin, la file est triée.
- Pour ouvrir les tickets d'un clic, une seule fois : ouvre un ticket dans l'onglet, puis « Apprendre de cette page » (ou colle l'adresse de ton raccourci « tt » avec %s à la place du numéro). L'adresse reste dans l'extension.
- « Cette page est la page de mon bac » la retient ; « Aller à la page de mon bac » y retourne.
- La récupération lit ce qui est affiché. Une catégorie repliée ou une page suivante n'est pas lue.

**Le bac complet** (rythme, passation, sauvegarde, fichier) s'ouvre dans un onglet depuis le bas du panneau. Panneau et onglet montrent le même bac.

**Après une mise à jour** (`ouvrir-bac.cmd` ou `git pull`) : clique « Recharger » sur l'extension dans `chrome://extensions`, puis recharge la page de l'outil.

## Où sont les données

Dans un fichier que tu choisis, par exemple dans le dossier de la page. Rien ne sort de la machine.

- **Au premier lancement :** clique **Créer le fichier du bac**, puis enregistre-le dans le dossier. Pas besoin de droits admin.
- **Aux lancements suivants :** Chrome ou Edge peut redemander ton accord : clique **Ouvrir mon bac**, puis **Autoriser**.
- **Sauvegarder :** copie le fichier `bac-tickets-donnees.json`. Le bouton **Sauvegarder** en télécharge aussi une copie datée.
- **Changer de PC :** copie la page et le fichier, puis **Ouvrir un fichier existant**.
- **Sur Firefox :** le fichier n'est pas possible. Le bac reste dans le navigateur, et seuls **Sauvegarder** et **Restaurer** passent par un fichier.

## Ce que fait le bac

- **Prochain ticket :** le premier de la file s'affiche en grand, avec la raison de sa place. Par exemple : « Jamais touché, ouvert il y a 17 j ».
- **La file, dans l'ordre où prendre les tickets :**
  1. Urgent
  2. À prendre en charge
  3. Qui traînent
  4. Plus de 48 h
  5. Du mouvement
  6. À revoir aujourd'hui
  7. À clôturer
  8. Plus dans ton bac
  9. À renseigner
  10. Plus tard
- **Prise en charge sous 5 jours ouvrés :** compté depuis l'ouverture (la date se lit aussi dans le numéro, AAMMJJ). À 2 jours ouvrés ou moins, le ticket passe juste après les urgents. Le premier débrief règle le délai : chaque débrief est une vraie action, il n'y a pas de simple « pris en compte ». En reprenant un bac déjà suivi (retour de cours, de congés), coche « Je reprends un bac déjà suivi » en collant la liste : les nouveaux tickets arrivent dans « Repris : déjà pris en charge ? », et tu réponds oui ou non pour chacun. Sur une fiche, « Déjà pris en charge » règle aussi le délai d'un seul ticket.
- **Qui traînent :** le ticket muet depuis le plus longtemps passe en premier. Un ticket que tu n'as jamais touché compte double. L'âge ne sert qu'à départager.
- **Règle des 48 h ouvrées :** à chaque débrief, tu choisis quand repasser : dans 2 h, demain ou dans 48 h. Le week-end ne compte pas.
- **Séance de concentration :** « Je m'y mets » lance un chrono de 15, 30 ou 45 min. Un appel ou une pause coupe la séance, puis tu la reprends. « Mettre de côté » garde le temps passé.
- **Chrono oublié :** passé la durée prévue, le chrono tourne toujours et le bac demande si tu es encore dessus. Sinon, dis ce que tu faisais depuis (bac, pause, appel, autre) : le ticket garde la durée prévue, le reste du temps va au bon endroit.
- **Débrief :** tu notes ce que tu as fait, ce qu'il reste à faire, qui doit agir et quand repasser. L'historique garde chaque passage.
- **Barre de la journée :** elle montre le temps passé en ticket, sur la gestion du bac, en appel, en autre travail et en pause (déjeuner compris), et le **temps mort**, c'est-à-dire le temps où rien n'est en cours.
- **On me demande… :** pour noter au vol ce qu'on te demande, sans lâcher ton ticket.
- **Ton rythme :** les tickets traités et clôturés chaque jour, sur les 10 derniers jours ouvrés.
- **Passation :** le texte prêt à coller pour le collègue qui reprend le bac.
- **Liste collée :** un numéro par ligne, ou la copie de la liste de l'outil. Coche « copie complète » : un ticket qui n'y est plus est mis à part.

## Limites actuelles

- **Une personne, un fichier :** chacun a son propre fichier de bac. Pour une équipe, la suite logique est un serveur avec un compte par technicien, puis une vue chef d'équipe.
- **Pas de lien automatique avec l'outil de tickets :** la liste se colle à la main. Un import par API serait possible si l'outil en a une, avec l'accord de la DSI.
- Les notes sont faites pour des mots à soi. Pas de mot de passe ni de configuration client dedans.

## Modifier le bac

Le code est dans `public/`. Après un changement, refabrique la page :

```powershell
node build.js
```

Tests :

```powershell
npm test
```
