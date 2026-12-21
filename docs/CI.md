# Pipeline de CI (lint + pruebas + build)

La integración de GitHub usada para crear este PR no tiene permiso para crear
archivos bajo `.github/workflows/`. Para activar el CI, crea manualmente el
archivo `.github/workflows/ci.yml` con este contenido (GitHub → Add file →
Create new file en la rama `chore/hardening-produccion`):

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    name: Lint, pruebas y build
    runs-on: ubuntu-latest
    timeout-minutes: 25
    steps:
      - name: Clonar repositorio
        uses: actions/checkout@v4

      - name: Instalar Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      # Nota: el repositorio aún no tiene package-lock.json, por lo que se usa
      # `npm install` en lugar de `npm ci`. Añadir el lockfile es un pendiente
      # del plan de producción (reproducibilidad de builds).
      - name: Instalar dependencias
        run: npm install --no-audit --no-fund

      - name: Lint
        run: npm run lint

      - name: Pruebas
        run: npm run test

      - name: Build de producción
        run: npm run build
```

## Notas

- Si algún paso llega rojo en `main` por deuda previa, no desactivar el CI:
  arreglar el fallo o marcar el paso con `continue-on-error: true` de forma
  temporal y abrir un issue para restablecerlo.
- Al añadir `package-lock.json` al repo, cambiar `npm install` por `npm ci` y
  activar `cache: npm` en `setup-node`.
- Considerar añadir después un job `audit` con `npm audit --audit-level=high`.
