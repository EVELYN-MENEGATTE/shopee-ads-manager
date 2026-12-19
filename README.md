# Gabits Ads Manager

Painel de consulta de Shopee Ads para a GabitsStore. Exibe investimento, receita atribuída e direta, ROAS, CTR, CPC, ACOS direto e pedidos diretos. Cruza as configurações das campanhas de produto com o catálogo para indicar itens que valem uma avaliação.

## Rodar

Use Node.js 22.9 ou posterior. O projeto roda sem instalar dependências.

```sh
npm start
```

Abra http://127.0.0.1:3000 para usar os dados de exemplo. O painel e a API local são servidos pelo mesmo endereço.

## Conectar a loja

1. Copie `.env.example` para `.env` e configure `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY` e `SHOPEE_SHOP_ID` do app de produção. Defina `APP_USER` e uma senha exclusiva de pelo menos 16 caracteres em `APP_PASSWORD`.
2. Se já tem o **refresh token atual** para esse mesmo app e loja, defina `SHOPEE_REFRESH_TOKEN`. O primeiro relatório troca esse token por um novo par. Nas próximas consultas o servidor usa o par salvo. Evite usar o mesmo refresh token simultaneamente em duas instalações.
3. Para autorizar pelo painel, configure o endereço HTTPS do painel seguido de `/api/shopee/callback` em `SHOPEE_REDIRECT_URL` e cadastre o domínio no aplicativo da Shopee. Use **Autorizar loja** e confirme na Shopee com a conta da loja configurada.
4. Execute `npm start`, entre no painel, selecione até 30 dias e clique em **Consultar Shopee**.

Use um único processo Node e armazenamento privado e persistente em `DATA_DIR` para preservar a autorização. Em servidor remoto, publique o painel atrás de HTTPS. O painel usa autenticação HTTP Basic. Guarde as credenciais no ambiente do servidor e exclua o arquivo `.env` da publicação. O relatório consulta a API sob demanda.

## Como interpretar

- Informe a margem de contribuição percentual antes da publicidade, descontando custos do produto, taxas e impostos. O resultado estimado usa a receita direta multiplicada por essa margem, menos o investimento. A margem é uma estimativa global para o período e não é conciliação financeira.
- As recomendações usam o resultado estimado e a margem alvo depois dos anúncios. Campanhas com menos de 30 cliques aguardam mais dados. Produtos com pelo menos cinco vendas e margem informada acima da meta são candidatos a teste, sujeitos à revisão da cobertura das campanhas. Esses limiares são heurísticas iniciais.
- Vendas, visualizações e favoritos vêm dos contadores do catálogo. Seus valores podem abranger um período diferente do filtro de Ads. A cobertura desta versão é a das campanhas de produto retornadas pelos endpoints consultados. Campanhas disponíveis somente por outros endpoints ficam fora dessa cobertura.
- A aplicação realiza consultas e recomenda ações no painel. A decisão e execução de alterações nos anúncios ficam na Shopee.

## Verificação

```sh
npm test
```

Os testes usam respostas simuladas para verificar a assinatura, a renovação concorrente e o fluxo do relatório. Confira permissões e campos com dados da sua loja na primeira consulta.

[Guia de autorização da Shopee](https://open.shopee.com/developer-guide/20) · [Referência de métricas diárias de campanhas de produto](https://open.shopee.com/documents/v2/v2.ads.get_product_campaign_daily_performance)

## Painel privado no Cloudflare

O Worker de produção `gabits-ads-live` é separado do site usado na avaliação. Ele usa
um Durable Object SQLite por loja para guardar a autorização e serializar a renovação
de tokens. A integração usa o fluxo de autorização da Open Platform Brasil.

1. Em **Settings → Variables and Secrets** do Worker de produção, configure
   `SHOPEE_SHOP_ID` (ID da loja, distinto do Partner ID), a nova chave de produção
   em `SHOPEE_PARTNER_KEY` como **Secret**, e uma senha privada de pelo menos
   16 caracteres em `APP_PASSWORD` também como **Secret**. O usuário é `gabits-admin`.
2. Na Shopee Open Platform, cadastre `https://gabits-ads-live.gabitsdesign.workers.dev`
   em **Live Redirect URL Domain**. O retorno completo é
   `https://gabits-ads-live.gabitsdesign.workers.dev/api/shopee/callback`.
3. Abra o [painel privado](https://gabits-ads-live.gabitsdesign.workers.dev/), entre,
   clique em **Autorizar loja** e confirme com a conta da loja configurada.
4. De volta ao painel, use **Consultar Shopee** para validar campanhas e catálogo.

O Worker de produção usa a configuração `nodejs_compat` e a origem oficial BR da
Shopee. O ambiente Sandbox pode usar um backend independente. O endereço do painel
de avaliação continua disponível para a conta de revisão com dados de exemplo.

## Análise de campanhas e produtos

- O painel consulta 28 dias por padrão. A recomendação financeira usa dias cuja janela de atribuição de até sete dias já encerrou. Os indicadores da tabela continuam mostrando o período completo escolhido.
- ROAS de equilíbrio = `1 / margem antes de Ads`. ROAS alvo = `1 / (margem antes de Ads − margem alvo)`. O resultado estimado é `receita direta × margem antes de Ads − investimento`.
- Escala exige volume de pedidos, retorno consolidado com folga e ausência de queda importante quando há duas janelas comparáveis. Avaliar pausa exige perda estimada e volume de cliques, com um piso ajustável para gastos sem pedidos. Os limiares dão consistência à triagem e podem ser revisados conforme a loja amadurece.
- O catálogo é comparado por vendas, visualizações e favoritos. Esses contadores podem abranger períodos diferentes do filtro de Ads. A ficha mostra campanhas com vínculo exclusivo ao produto. Campanhas com múltiplos produtos não têm seu gasto rateado.
- Em **Detalhes**, a margem de campanha pode substituir a margem do produto ou da loja. O produto aceita ticket esperado para calcular CPA máximo e teto inicial do teste. As margens e tickets específicos ficam no navegador.

## Automação e instalação por cliente

O painel de produção salva relatórios diários, exibe o horário da próxima consulta e mantém a última atualização disponível durante falhas temporárias. O proprietário pode salvar a margem geral no servidor para aplicá-la à recomendação diária. O plano de ação e o arquivo CSV são de consulta e revisão.

Para instalar uma cópia com Worker e dados exclusivos de outra loja, use o [guia de instalação por cliente](INSTALACAO-CLIENTE.md) e o arquivo `customer.env.example`.
