# Solicitação Go Live · Shopee Open Platform

## Product Brief

| Campo | Preenchimento |
| --- | --- |
| Business Product URL | https://gabits-ads-review.gabitsdesign.workers.dev/ |
| Test Username of Business Product | `shopee-review` |
| Test Password of Business Product | Senha exclusiva da avaliação, entregue separadamente. |
| Brief Introduction | Texto em inglês abaixo. |
| Your client user interface screenshot | `Gabits-Ads-Manager-Painel.png`, captura do painel de avaliação. |
| Buyer PII access | Desativado. |

### Brief Introduction

Gabits Ads Manager is an internal dashboard for GabitsStore in Brazil. It reads Shopee Ads campaign metrics and product catalog data to track ad spend, attributed sales, ROAS, clicks, and conversions. It recommends campaigns to review and products to test. Recommendations are reviewed manually. The app does not modify campaigns or require buyer personal information. The evaluation site uses sample data.

### Como avaliar

A conta de avaliação mostra campanhas e produtos simulados. Abra a visão geral, consulte as próximas ações e altere a margem e o filtro na seção Campanhas.

## Authorization Information

- **Test Redirect URL Domain** recebe a origem HTTPS do backend configurado para o Sandbox.
- **Live Redirect URL Domain** recebe a origem HTTPS do backend configurado para a produção.
- **URL completa de retorno** no backend utiliza o caminho `/api/shopee/callback`.
- O endereço workers.dev acima hospeda a avaliação. A configuração do domínio de retorno depende da hospedagem do backend da integração.

[Abrir Shopee Open Platform](https://open.shopee.com/console/app) · [Guia de autorização](https://open.shopee.com/developer-guide/20)
