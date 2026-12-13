# Frontend HTML

Rownolegla, uproszczona wersja aplikacji bez Reacta. Nie zawiera panelu planisty ani
edycji siatki planu. Pelna aplikacja React znajduje sie w `src/`.

Docelowy adres wdrozenia: `https://iis.ans-elblag.pl/~patryk/`.
Frontend korzysta ze sciezki `/api`, dlatego serwer domeny musi przekazywac
zapytania `/api/*` do backendu Node.js.

## Wdrozenie pelnej aplikacji React

Aby opublikowac panel planisty i edycje siatek, zbuduj frontend React:

```bash
npm run build
```

Opublikuj zawartosc katalogu `dist/` jako `/~patryk/`. Nie wdrazaj w tym celu
pliku `index.html` ani katalogow `css/` i `js/` z `frontend-html/`, bo to
uproszczona, niezalezna wersja aplikacji. Backend z aktualnymi trasami `/api`
musi byc wdrozony osobno i uruchomiony ponownie po zmianach.

## Uruchomienie uproszczonej wersji HTML

```bash
npx vite frontend-html --host 127.0.0.1 --port 4173
```

Backend uruchom osobno na porcie `5000`, aby logowanie moglo korzystac z `/api/auth/login`.

Na serwerze uczelni katalog zawierajacy `index.html`, `css/` i `js/` moze byc
opublikowany jako `/~patryk/` tylko wtedy, gdy ma byc uzywana ta uproszczona
wersja. Backend powinien byc dostepny pod tym samym hostem przez `/api`
(reverse proxy lub konfiguracja serwera uczelni).

## Kolejne etapy

1. przeniesienie publicznego planu zajec,
2. wspolny router i obsluga sesji,
3. panel studenta,
4. panel wykladowcy,
5. panel planisty,
6. panel administratora.
