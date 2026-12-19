# Gabits Ads Manager para uma loja

Cada instalação usa um Worker, um banco de dados e credenciais exclusivos de uma loja. A versão automática consulta campanhas de produto e catálogo, guarda os relatórios e organiza as recomendações. O lojista decide e executa alterações no próprio Shopee Ads.

## Pré-requisitos do cliente

- Conta Cloudflare com **workers.dev** ativo e acesso para publicar Workers nessa conta.
- App de produção aprovado na Shopee Open Platform com acesso às consultas de Ads e catálogo para a loja autorizada.
- Shop ID da loja e Node.js 22.9 ou posterior na máquina de instalação.

## Instalar

1. Copie `customer.env.example` para `.env.customer`. Use um nome de Worker exclusivo e uma senha forte, de pelo menos 16 caracteres, exclusiva desta loja.
2. Preencha o Account ID da conta Cloudflare do cliente e um token com permissão de edição de Workers limitado a essa conta. Preencha as credenciais do app da Shopee. Mantenha `.env.customer` em armazenamento privado.
3. Na pasta do projeto, execute `node --env-file=.env.customer deploy/install.mjs`. O instalador cria uma instalação nova e retorna a URL, o domínio de redirecionamento e o usuário do painel.
4. Na Shopee Open Platform, cadastre o valor `redirectDomain` em **Live Redirect URL Domain**. Abra a URL do painel e entre com o usuário retornado e a senha da instalação.
5. Clique em **Autorizar loja**. O titular da loja deve entrar na Shopee e confirmar a autorização. Depois do retorno, confira **Atualização automática**. O painel agenda a primeira coleta e repete a rotina diariamente por volta das 06h de Brasília.

O instalador recusa nomes de Worker existentes. Para manter o isolamento, use a conta e as credenciais do próprio cliente. Compartilhe o endereço e a senha por canais privados.

## Operação e entrega

- O painel guarda até 30 dias de relatórios diários. Se uma coleta falhar, preserva a última versão e tenta novamente na mesma manhã, dentro da janela de novas tentativas.
- Use **Configurar margens → Salvar no servidor** para incluir a rentabilidade na análise automática. Ajustes específicos por campanha ou produto ainda ficam no navegador.
- **Produtos para avaliar** inclui fila prioritária, fila exploratória, revisão de Ads anterior e páginas que acumulam visitas sem vender. Exporte o CSV quando precisar de uma cópia local.
- A janela do histórico de Ads e os contadores acumulados ou de período não informado do catálogo são apresentados separadamente. Métricas indisponíveis ficam em branco ou com traço.
- Na entrega, confirme o status da loja autorizada, a primeira consulta real e o próximo horário na interface. Se o acesso expirar ou for revogado na Shopee, reautorize a loja pelo painel para retomar as consultas.
- Para encerrar a operação, a loja pode revogar o app na Shopee. Antes de remover a instalação Cloudflare, exporte os dados que o cliente precisa manter.

## Oferta

**Gabits Ads Manager** é um painel privado para lojistas Shopee. A instalação conecta uma loja à Open Platform e atualiza diariamente campanhas, vendas, visualizações e favoritos do catálogo. O painel apresenta prioridades de teste, campanhas para revisão, histórico e exportação. O preço da instalação, suporte e eventuais custos do ambiente precisam constar na proposta de cada cliente.
