# Contributing & GitFlow Engineering Guide

Este projeto adota um fluxo **GitFlow Enterprise**, **Conventional Commits** e **Semantic Versioning (SemVer)** para manter o histórico rastreável, auditável e pronto para CI/CD.

## Arquitetura de Branches

| Camada | Branch / Padrão | Propósito | Origem | Destino (Merge `--no-ff`) |
| :--- | :--- | :--- | :--- | :--- |
| **Produção** | `main` | Código estável de produção com tags SemVer (`vX.Y.Z`) | `release/*`, `hotfix/*` | — |
| **Integração** | `develop` | Integração contínua da próxima versão | `feat/*`, `fix/*`, `chore/*` | `release/*` |
| **Funcionalidades** | `feat/<escopo>` | Novas capacidades, motores ou módulos | `develop` | `develop` |
| **Infra & Manutenção** | `chore/<escopo>` | Tooling, CI/CD, scripts e higiene do repositório | `develop` | `develop` |
| **Estabilização** | `release/<x.y.z>` | Polimento de versão, changelog e verificação de release | `develop` | `main` + `develop` |
| **Correções Críticas** | `hotfix/<x.y.z>` | Correções urgentes direto sobre produção | `main` | `main` + `develop` |

## Padrão de Commits (Conventional Commits)

```text
<tipo>(<escopo>): <descrição imperativa e objetiva>

[corpo opcional explicando o porquê técnico]
```

Tipos aceitos: `feat`, `fix`, `perf`, `refactor`, `build`, `ci`, `docs`, `test`, `chore`, `assets`.

## Verificação Local Obrigatória antes de PR

```powershell
# 1. Typecheck + bundle de produção do frontend
npm run build

# 2. Verificação e suíte de testes dos motores Rust
cd src-tauri
cargo check --all-targets
cargo test --lib
```
