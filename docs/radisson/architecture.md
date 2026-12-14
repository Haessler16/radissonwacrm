# Arquitetura — Radisson Smart Reception

**Fase:** 02 — fundação hoteleira
**Base:** fork de WACRM (`183b310`, branch `dev`)
**Data:** 2026-12-14

## 1. O que mudou

O produto passa a ter um vocabulário hoteleiro ao lado do schema de CRM. Nada
do CRM foi removido: as tabelas continuam, as telas continuam, e a migração de
papéis acontece em paralelo (`account_role` convive com `hotel_role`).

```text
UI (Next.js 16, App Router)
  Atendimento · Dashboard · Base de conhecimento · Documentos · Configurações
        │
        │ sessão Supabase (cookie)
        ▼
Route Handlers + Server Components
  canCapability() / requireCapability()   ← src/lib/auth/capabilities.ts
        │
        ├── Domínio hotel (TS, sem I/O)   ← src/lib/hotel/*
        │     roles · capabilities · departments · categories
        │     conversations · knowledge · documents · audit · navigation
        │
        ├── Provider WhatsApp             ← src/lib/whatsapp/providers/*
        │     MockWhatsAppProvider · MetaCloudProvider
        │
        ▼
Postgres + RLS
  has_capability() · role_capabilities · profiles.departments
  conversations.department/category/hotel_status
  ai_knowledge_documents.status/audience/vigência
  hotel_documents · document_access_log · hotel_audit_events
```

## 2. Camadas e responsabilidades

| Camada | Onde | Regra |
|---|---|---|
| Domínio | `src/lib/hotel/` | Puro, testável, sem rede e sem Supabase. Define o vocabulário do hotel. |
| Autorização | `role_capabilities` + `has_capability` (SQL) e `src/lib/auth/capabilities.ts` (servidor) | O banco é a autoridade. TS é espelho para a UI. |
| Provider | `src/lib/whatsapp/providers/` | O domínio não conhece a Meta. |
| Persistência | `supabase/migrations/072–074` | Migrações novas; nenhuma antiga editada. |
| Apresentação | `src/app/(dashboard)/*`, `src/components/layout/sidebar.tsx` | pt-BR, sem seções de CRM no menu. |

## 3. Decisões registradas

| # | Decisão | Registro |
|---|---|---|
| 1 | Autorização por capacidade + âmbito, catálogo em tabela | `audit/adr-001-role-model.md` |
| 2 | `owner` e `admin` viram `admin`; `agent` vira `receptionist` | `LEGACY_ROLE_MAP` (TS) e backfill da 072 |
| 3 | Categorias não são departamentos; `events` é a única categoria `eventsOnly` | `src/lib/hotel/categories.ts` |
| 4 | `conversations.status` (legado) continua gravável e é sincronizado com `hotel_status` por trigger | migração 072 |
| 5 | Documento de hóspede nunca entra no RAG | `isIndexableInKnowledgeBase` |
| 6 | Mock de WhatsApp é proibido em produção (duas travas) | `mock-provider.ts` + `createWhatsAppProvider` |

## 4. O que ainda não está ligado

Ver `implementation-status.md` para a lista item a item. Em resumo: as rotas
de envio e o webhook ainda chamam `meta-api.ts` diretamente; o provider existe
e é testado, mas a troca dos call sites é a etapa 2.4/2.5 do plano. As rotas
antigas continuam usando `requireRole`; a nova capacidade é aplicada por RLS e
pelas telas novas.
