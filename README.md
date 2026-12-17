# System planowania zajęć

Aplikacja React + Vite z backendem Express/PostgreSQL do planowania i przeglądania planów zajęć.

## Uruchomienie i testy

```bash
npm install
npm --prefix backend install
npm run dev
npm --prefix backend start
```

Inicjalizacja nowej, pustej bazy danych:

```bash
createdb -U <użytkownik> <baza>
psql -U <użytkownik> -d <baza> -v ON_ERROR_STOP=1 -f schema.sql
```

Plik `schema.sql` zawiera kompletny, aktualny schemat (tabele, ograniczenia, indeksy, funkcje, triggery oraz dane słownikowe). Do aktualizacji istniejących baz służą migracje (`npm --prefix backend run migrate`); backend automatycznie wykonuje też wybrane migracje przy starcie.

```bash
npm test
npm run lint
npm run lint:backend
npm run build
```

Testy integracyjne backendu wymagają skonfigurowanej bazy PostgreSQL (`backend/.env`) i można je uruchomić przez `npm run test:integration`.

## Profile optymalizacji i scenariusze

Migracja `add_optimization_profiles_and_scenarios.sql` dodaje do tabeli `plan` kolumny profili optymalizacji, nazw i opisów scenariuszy oraz metadanych; backend uruchamia ją również automatycznie przy starcie. W nowej bazie utworzonej z `schema.sql` te kolumny są już zawarte.

- `GET /api/planista/profiles` – lista dostępnych profili optymalizacji (m.in. zbalansowany, zwarty, wczesny, rozłożony, przyjazny wykładowcom).
- `POST /api/planista/generate` – generowanie planu z polami `optimizationProfile`, `scenarioName`, `scenarioDescription`; odpowiedź zawiera `planId` i `metadata`.
- `GET /api/plan/scenarios` – lista zapisanych scenariuszy z podsumowaniem.
- `GET /api/plan/scenarios/compare?ids=1,2` – porównanie dwóch scenariuszy (dodane, usunięte, przeniesione zajęcia, zmiany sal).
- `GET /api/plan/scenarios/:id` – szczegóły scenariusza wraz z raportem.
- `PUT /api/plan/scenarios/:id` – edycja nazwy i opisu scenariusza.
- `GET /api/plan/export/:id/csv` oraz `GET /api/plan/export/:id/ics` – eksport planu do CSV i kalendarza.

Profil dostarcza wagi kryteriów miękkich (`windowPreference`, `latePreference`, `spreadPreference`, `morningPenalty`), `maxHour` oraz `maxTimeSeconds`. Jawne wartości przekazane w żądaniu nadpisują wartości z profilu.

## Integracje zewnętrzne

- `GET /api/integrations/status` – publiczny status dostępnych integracji.
- `GET /api/integrations/plans/:id/export?format=csv|ics` – eksport planu przez API (nagłówek `X-Integration-Key`).
- `POST /api/integrations/plans/import` – import scenariusza z raportem JSON (nagłówek `X-Integration-Key`).

Endpointy `/api/integrations/plans/*` wymagają ustawienia `INTEGRATION_API_KEY`; brak klucza zwraca `503`.

Opcjonalne zmienne środowiskowe backendu:

- `INTEGRATION_API_KEY` – klucz dla endpointów integracyjnych.
- `PLAN_WEBHOOK_URL` i opcjonalnie `PLAN_WEBHOOK_KEY` – powiadomienie webhook po wygenerowaniu planu (`POST` z podsumowaniem zdarzenia `plan.generated`).
- `CORS_ORIGIN` – lista dozwolonych originów oddzielonych przecinkami; `CORS_ALLOW_ALL=true` wyłącza restrykcje (nie zalecane na produkcji).
- `LOGIN_MAX_ATTEMPTS`, `LOGIN_WINDOW_MINUTES`, `LOGIN_BLOCK_MINUTES` – konfiguracja limitu nieudanych prób logowania (`429` z nagłówkiem `Retry-After`).
- `JSON_BODY_LIMIT` – limit rozmiaru żądania JSON (domyślnie `1mb`; przywracanie kopii JSON ma podwyższony limit `100mb`).
- `TRUST_PROXY=true` – włączenie zaufania do nagłówków proxy (np. HTTPS/HSTS za reverse proxy).

## PWA

Aplikacja zawiera manifest (`public/manifest.webmanifest`), ikony (`public/icons/*`) i service worker (`public/sw.js`) rejestrowany w trybie produkcyjnym z uwzględnieniem `base` Vite. Service worker cache'uje statyczne zasoby aplikacji i zwraca czytelny błąd offline dla żądań API. Użytkownik może zainstalować aplikację z poziomu przeglądarki; komponent `PwaInstallPrompt` pokazuje zachętę lub informację o braku połączenia.

## Bezpieczeństwo

Backend ustawia nagłówki bezpieczeństwa, restrykcyjny CORS, limit rozmiaru JSON, ogranicza liczbę prób logowania oraz używa porównania hasła bcrypt (z zastępczym hashem przy nieistniejącym koncie dla stałego czasu odpowiedzi).
