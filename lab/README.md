# PokéCoop: laboratório do cabo virtual e roteiro de integração

## Fase diagnóstica: cabo virtual

O laboratório executa dois GBAs no mesmo processo WASM com cabo virtual. Dois clientes WebSocket recebem somente a sua própria tela e enviam seu controle. A emulação espera o segundo participante, pausa quando a conexão fecha e zera botões pendentes. Serve apenas em loopback e não dispõe de API de save. Não foi conectado ao mapa, aos convites ou ao volume da campanha.

- **Controle negativo:** um núcleo isolado mostrou `NO LINK`.
- **Controle positivo:** dois núcleos vinculados mostraram `LINK ACTIVE` com a ROM diagnóstica. Duas abas no mesmo computador mostraram papéis P1 e P2 e telas distintas. Ao fechar P2, P1 voltou a aguardar.
- **FireRed Speedchoice:** a ROM local existente renderizou nos dois núcleos em uma prova de inicialização separada, sem abrir nenhum save. Isso não valida o menu de link, duelo, troca ou transferência de progresso.
- **EmulatorJS atual:** o pacote oficial `mgba-wasm.data` 4.2.3 é o core 2.0.2, com wrapper Libretro. O app existente não liga o serial entre duas instâncias. O laboratório comprova outro runtime; não prova que a build atual ou seu Netplay oferece essa função.
- **Pendentes:** duas máquinas físicas, latência na LAN, duelo FireRed da campanha pela LAN, troca persistente, credenciais de reconexão e coop de campanha. Ao fechar/reabrir uma aba no laboratório, a vaga pode ser reaproveitada; isso não é reconexão autenticada.

## Reproduzir em Windows com Node 24 e Docker

```powershell
npm.cmd ci --ignore-scripts
powershell -File lab/prepare.ps1
$env:POKECOOP_LINK_ASSETS = (Resolve-Path ./link-spike-assets).Path
node --test lab/*.test.mjs
node lab/run.mjs ./link-spike-assets
```

Abra `http://127.0.0.1:8086/` em duas abas. Não exponha o laboratório na rede: ele não autentica jogadores. Use Ctrl+C para encerrar. Nada debaixo de `link-spike-assets/` deve ser commitado. O preparo baixa fontes e binário do fork com revisão fixa e confere o SHA-256 do JS e WASM. A imagem do compilador precisa estar disponível no Docker; os artefatos não entram na imagem do jogo. O cabeçalho da fixture precisou de título GBA de 12 bytes e checksum correto; a execução desse núcleo exigiu preencher a pequena ROM diagnóstica até 1 MiB. Sem `POKECOOP_LINK_ASSETS`, os dois testes de emulação são ignorados de propósito.

## Próximos critérios de aceite

1. **Duelo amistoso nativo:** dois processos de navegador em máquinas diferentes recebem pelo servidor a mesma luta de link do FireRed. Validar menu nativo, primeira ação de cada lado, dano, troca de Pokémon, resultado, cancelamento e queda. Preparar o duelo a partir de cópias de dois saves de QA; comprovar checksum idêntico dos saves de campanha antes e depois. Não assinalar vitória no painel sem confirmação dos dois lados.
2. **Troca:** travar as duas revisões dos saves, invalidar aceite após qualquer alteração e aplicar o par de saves produzidos pela troca nativa em uma transação recuperável. Não construir Pokémon a partir do painel de equipe: ele não inclui os dados completos do monstro. Usar identificador idempotente e um registro durável: se o servidor cair, ou o par não foi publicado, ou ambos os saves novos são recuperados. Exercitar a interrupção antes da confirmação, entre a gravação dos dois arquivos e depois de confirmar antes de reenviar.
3. **Janice 2v2:** o cabo não ensina o script da Janice a distribuir controle para dois humanos. Implementar no patch de campanha a entrada explícita do segundo jogador, com um Pokémon ativo por pessoa e ação por turno. Preservar o solo. Validar vitória individual, papel de ajudante sem recompensa, pausa com prazo e desistência sem alterações. Só depois replicar em treinadores, rival e ginásios.
4. **Antes de publicar:** teste de revisões de SRAM/checkpoint, caminhos solo e campanha em fases diferentes, reinício do servidor, perfis separados e regressão na 8080. Medir custo e latência de transmitir vídeo antes de escolher o formato de produção.

## Skills aplicadas

- **Software Engineering:** checkout separado e smoke test no ponto em que o usuário acessa o laboratório.
- **Brainstorming:** comparei cabo nativo, simulação web e hospedagem dos dois núcleos. O piloto preserva o combate nativo; o simulador não é apresentado como substituto.
- **Writing Plans:** critérios de entrega separados por duelo, troca e campanha; validação de recuperação antes de promover.
- **Test-Driven Development:** escrevi primeiro os testes de pausa e controle independente e só depois implementei a sessão.
- **Verification Before Completion:** separei os testes da ligação diagnóstica das funções reais ainda não demonstradas.
- **Browser:** conferi os dois framebuffers na página real e o estado de espera após desligar um participante.

## Repositórios e como foram usados

| Repositório | Uso |
| --- | --- |
| [Spuds0588/mgba-splitscreen](https://github.com/Spuds0588/mgba-splitscreen/tree/a8cb708e04be7d0ba8eabfd6b44349a43bc59607) | **Usado no laboratório.** WASM e fixture em revisão fixa. O script baixa localmente; não há binários do fork ou ROMs neste PR. O fork indica MPL-2.0. |
| [EmulatorJS](https://github.com/EmulatorJS/EmulatorJS) e [core mGBA](https://github.com/EmulatorJS/mgba) | **Inspecionados.** Baseline Libretro do projeto; conferi os metadados do [pacote distribuído](https://cdn.emulatorjs.org/4.2.3/data/cores/) e o carregador existente. |
| [mgba-emu/mgba](https://github.com/mgba-emu/mgba) | **Referência.** Cabo local e arquitetura de emulação; não troquei o núcleo padrão do jogo por ele. |
| [Aelvryx/mgba-wifi-link](https://github.com/Aelvryx/mgba-wifi-link) | **Avaliado.** Referência para sincronizar entre máquinas via Netpacket, mas a compatibilidade com o loader web não está comprovada. Não incorporado. |
| [pret/pokefirered](https://github.com/pret/pokefirered) | **Referência técnica para a próxima fase.** Decompilação pública para leitura dos scripts, link e campanha; nenhum arquivo importado. |
| [smogon/pokemon-showdown](https://github.com/smogon/pokemon-showdown) | **Avaliado e não adotado.** Simulação separada não resolve o cabo, as trocas ou os saves nativos. |

Não redistribua ROMs de varejo. Antes de promover um fork ou o seu binário, verificar licenças e avisos dos componentes e a política de distribuição.

## Duelo nativo com saves sintéticos

O cenário usa a revisão nativa Speedchoice já adotada pelo PokéCoop. A preparação abre o Cable Club pelo script e pelas teclas normais do jogo, sem escrever flags de batalha. ALEX e BLAIR usam saves sintéticos que nunca são gravados em disco nem importados da campanha. Ao fim da luta, reinicie o processo de laboratório para repetir o cenário.

```powershell
$env:POKECOOP_FIRERED_ROM = (Resolve-Path ./roms/pokefirered-speedchoice-coop.gba).Path
node --test lab/*.test.mjs
node lab/run.mjs ./link-spike-assets 8086 $env:POKECOOP_FIRERED_ROM
```

Aguarde o endereço ser impresso, abra duas abas e use **Z** para escolher FIGHT e depois TACKLE em cada uma. A instalação de jogo na 8080 não é interrompida. O modo é local, sem autenticação; não o exponha em LAN ainda. Não inclua a ROM no Git.

**Verificado:** o roteiro original mostrou o link 2P, abriu o duelo com os dois Pokémon, aceitou ações independentes e registrou dano. O teste verificou queda de HP de BLAIR de 18 para 0, retorno dos dois ao campo e SHA idêntico da ROM. Nas duas abas foram conferidos os menus reais, com Pikachu no P1 e Jigglypuff no P2, e a pausa ao fechar a segunda aba. Não validei toda a luta clicando nos dois navegadores: o combate completo é exercitado pelo teste automatizado do núcleo. Ainda não há integração com convites, saves reais ou dispositivos físicos diferentes.

**Referência adicional aplicada:** [pret/pokefirered](https://github.com/pret/pokefirered) forneceu a descrição dos setores/checksums, estrutura de party, sequência de Cable Club e posições do Colosseum. Não há código do jogo, binário nem save importado neste PR.

## Piloto pelo convite da sala

O piloto fica **desligado por padrão**. Na revisão nativa, com um servidor de QA separado e o recurso ligado, dois membros da mesma sala podem enviar e aceitar **Duelo amistoso 1v1**. O aceite mostra **Abrir duelo de treino** para cada um; as vagas são reservadas para quem recebeu o link, inclusive se o convidado abrir antes do anfitrião. A URL identifica apenas a partida descartável, não a conta da sala. Não compartilhe o link individual.

O worker só inicia quando os dois entram. Enquanto prepara o FireRed, a campanha continua respondendo em paralelo. Uma queda pausa o jogo, zera as teclas e guarda a mesma vaga por 30 segundos. Há limite de um duelo simultâneo por processo e nenhuma pontuação, alteração de ROM ou gravação em saves da campanha. A tela usa o FireRed original da revisão testada, mas ALEX e BLAIR são personagens fictícios.

Para reproduzir, use a pasta de artefatos e a ROM local já configuradas acima. Inicie em loopback, com outro diretório de sessões, sem interromper o app principal:

```powershell
$env:ROOM_DATA = Join-Path $env:TEMP ("pokecoop-qa-" + [guid]::NewGuid().ToString("N"))
$env:HOST = "127.0.0.1"
$env:PORT = "8086"
$env:ROOM_ROM_FILE = $env:POKECOOP_FIRERED_ROM
$env:POKECOOP_DUEL_ASSETS = $env:POKECOOP_LINK_ASSETS
node server.mjs
```

No teste manual, use dois perfis de navegador para a sala (abas do mesmo perfil compartilham a identidade da campanha). Não aponte ROOM_DATA para /data nem exponha o piloto à internet. O teste integrado automatizado cria duas identidades independentes, aceita o convite pelo WebSocket real, recebe imagem dos dois lados, derruba e reconecta o segundo cliente e compara os saves fictícios antes/depois. A prova física em duas máquinas ainda é pendente.

### Referências novas aplicadas ou avaliadas

- [Colyseus](https://github.com/colyseus/docs/blob/master/pages/room/reconnection.mdx): usei o padrão de reservar a vaga durante uma janela de reconexão e não deixar um espectador tomar o controle.
- [boardgame.io](https://github.com/boardgameio/boardgame.io/blob/main/docs/documentation/api/Lobby.md): usei como referência para credencial separada por jogador, emitida depois do aceite e nunca divulgada no estado público.
- [ws](https://github.com/websockets/ws#how-to-detect-and-close-broken-connections): dependência já existente e reaproveitada; ping/pong identifica quedas sem fechamento limpo. Frames atrasados são descartados quando o socket tem dados na fila.
- [Pion WebRTC](https://github.com/pion/webrtc/tree/main/examples/play-from-disk): avaliado como opção para vídeo comprimido e Internet. Não foi integrado: o piloto mantém a mesma origem, o WebSocket existente e execução local.
- **Skills:** Brainstorming e Writing Plans para delimitar treino vs. campanha; Test-Driven Development para vaga, aceite e reconexão; Systematic Debugging para corrigir a limpeza do temporizador; Verification Before Completion para rodar integração real e preservar saves byte a byte.

## Aceite do piloto em duas máquinas (LAN privada)

Use um host de teste e um segundo computador na mesma rede privada autorizada. Parta do servidor integrado acima, nunca de `lab/run.mjs`, que não autentica jogadores.

1. No host, configure `ROOM_DATA` como diretório descartável, mantenha a ROM e os artefatos locais, e altere `HOST` de `127.0.0.1` para o IPv4 privado da interface de teste. Use uma única porta temporária livre para o piloto; não substitua a instância normal. Não encaminhe portas no roteador nem use túnel público.
2. Nos dois computadores, abra o mesmo endereço privado do host. Use nomes fictícios, entre na mesma sala e aceite o convite de duelo. Não compartilhe a URL individual do duelo.
3. Conclua um 1v1 de treino. Em uma segunda partida, desconecte o Wi-Fi do segundo computador durante a escolha de golpe e reconecte. O primeiro precisa ver a pausa e o segundo deve voltar à mesma vaga. Se o socket antigo ainda estiver ativo, a tela deve continuar tentando, sem bloquear a reconexão nem mover o controle para outro jogador.
4. Repita a queda e espere mais de 30 segundos **após a pausa aparecer** no primeiro computador. O duelo deve encerrar sem vitória registrada; a sala deve aceitar um novo convite. A detecção de perda de rede pode levar alguns segundos antes de a janela de 30 segundos começar.
5. Confirme que os saves descartáveis permanecem idênticos (SHA-256 antes/depois), guarde apenas os resultados do teste e encerre o servidor de QA. Não anexe ROM, saves, links individuais ou IP privado ao PR.

Registre os navegadores e o resultado de cada rodada. Duas abas ou dois processos no mesmo PC não substituem esse aceite.

## Onda seguinte: elegibilidade, times copiados e gravação recuperável

Todos os itens abaixo usam dados sintéticos e ficam fora das rotas ativas do jogo. O piloto acessado pelo convite ainda abre apenas personagens de treino.

- **Duelo:** o navegador diferencia sala vazia, jogo pausado, queda de conexão e expiração. Seu limite local de tentativa (45 s) cobre a detecção da queda mais os 30 s de reserva da vaga; não é o cronômetro do servidor. A página pode retornar à sala sem carregar o ticket.
- **Time copiado:** `duel-campaign-party.mjs` extrai somente a equipe de FLASH1M (128 KiB), verifica os dois bancos rotativos, checksum dos setores e dos Pokémon, e só grava na cópia descartável do Cable Club. A prova de 1v1 usa um Pokémon diferente da fixture padrão e não devolve SRAM alguma à campanha. O formato de setores segue [pret/pokefirered: save.c](https://github.com/pret/pokefirered/blob/master/src/save.c). Isso não valida todos os IDs do jogo e não habilita o uso de saves de usuários. A integração ainda deve verificar a revisão da ROM, validar o conteúdo para a revisão exata, usar o mesmo identificador de save da sala e não tratar o checkpoint do emulador como FLASH.
- **Troca:** o armazenamento do laboratório grava duas revisões e o recibo da operação em uma transação. Há provas de recuperação se o processo cair durante a gravação ou depois da confirmação no banco e antes da resposta. Ainda faltam consentimento ligado às revisões e à oferta exata, a troca nativa e migração coordenada de todos os leitores e gravadores. Não espelhar o banco em arquivos independentes.
- **Janice:** a política separa jogadores elegíveis de ajudantes, rejeita resultados divergentes e não emite crédito em caso de derrota ou abandono. O resultado tem de vir do jogo, não do navegador. O módulo não inicia a batalha nem altera o save; ainda faltam 2v2 nativo e registro idempotente por jogador.

Próximo aceite de jogo continua sendo duas máquinas físicas em LAN privada. A execução em loopback não substitui esse teste.

## Itens do começo da história

Com `POKECOOP_LINK_ASSETS` e `POKECOOP_FIRERED_ROM` configurados, rode `node --test lab/native-story-items.test.mjs`. Os cenários usam saves sintéticos e acionam os diálogos com os controles do mGBA. A suíte verifica a Poção da Rota 1, o pacote no Mart de Viridian, a troca do pacote pela Pokédex e pelas cinco Poké Bolas no laboratório, e o Mapa da Cidade entregue por Daisy. Ela também cobre a repetição da conversa e a retomada da Poção após um save nativo.

## Save do jogo e retomada automática

São duas coisas diferentes. O **save do jogo** é feito em **Start → Salvar** no FireRed e deve ser sincronizado com a sala. A **retomada automática** guarda um estado do emulador e só deve ser aceita se a ROM, a revisão do save, o mapa, o quadrado e a altura coincidirem. Sem confirmação de sincronização, fechar a aba não garante que o último passo seja recuperado.

Para validar o save em uma sala descartável:

1. Use o mesmo endereço (incluindo porta), o mesmo link da sala e o mesmo perfil do navegador ao reabrir. O nome exibido não prova a identidade; não crie uma nova entrada para testar retorno.
2. Em área estável, anote a posição A, ande até B, use Start → Salvar e aguarde a confirmação de sincronização. Ande a C sem salvar de novo.
3. Reabra o mesmo link pelo save do menu, sem escolher a retomada automática. Use Continuar e confira B, não A nem C, além da equipe. Em mapas especiais, siga o destino de retorno definido pelo próprio FireRed, não um quadrado arbitrário.
4. Repita com a retomada automática em uma sessão separada: valide mapa, X, Y e altura do último checkpoint compatível. Teste também um checkpoint com revisão antiga, que deve ser ignorado mesmo se trouxer coordenadas plausíveis.
5. Compare o save do outro jogador antes e depois. Abrir em outro perfil ou alternar localhost/IP pode criar outra identidade; isso não mede perda de progresso.

Evidência: `lab/campaign-http-resume.test.mjs` verifica persistência e isolamento de save/checkpoint após novo processo do servidor; `lab/native-resume.test.mjs` verifica o menu nativo e retorno ao ponto persistido. Os testes de frontend cobrem captura de altura, validação exata da posição e mutação de SRAM durante um envio em andamento. Não trate nenhum desses testes como validação da LAN em dois computadores.

## Troca do Cable Club: consentimento e verificação em laboratório

A autorização exige que os dois participantes confirmem a mesma proposta, incluindo sala, ROM, os dois slots escolhidos e as revisões dos saves. Trocar a oferta, gravar um save novo ou remover o Pokémon invalida as confirmações antigas. Recuperar a autorização em memória não substitui guardar o comando antes de iniciar um worker na versão integrada.

A checagem dos exports exige uma geração válida mais recente nos dois saves, os mesmos treinadores, os Pokémon recebidos nos slots autorizados e nenhum Pokémon adicional removido ou duplicado. Os registros dos Pokémon não escolhidos não podem mudar. Para os escolhidos, a regra aceita apenas a amizade redefinida em 70 pelo [FireRed durante a troca](https://github.com/pret/pokefirered/blob/master/src/trade_scene.c#L1003-L1028). O piloto não aceita ovos, correio ou evolução por troca. A prova de gravação usa transação SQLite única, compara as duas revisões anteriores e permite consultar a mesma conclusão sem reaplicar a troca.

Essas funções permanecem fora das rotas ativas. Para integrar com a campanha, ainda é necessário vincular as duas autoridades de sala às revisões do storage, validar outros efeitos nativos do jogo (por exemplo, a Pokédex) e migrar em conjunto os leitores e gravadores existentes do save.

### Prova nativa isolada

`node --test lab/native-trade.test.mjs`, com `POKECOOP_LINK_ASSETS` e `POKECOOP_FIRERED_ROM` configurados: dois jogadores fictícios usam o balcão, o menu e as duas confirmações do próprio jogo. Confirmar só de um lado mantém as duas equipes originais. Depois da segunda confirmação, Jigglypuff entra no primeiro time e Pikachu no segundo, enquanto Rattata e Pidgey permanecem nos respectivos times. O teste espera os dois saves nativos avançarem, grava os dois resultados, reabre o banco, repete a mesma operação sem duplicar e abre novas instâncias de mGBA com as equipes trocadas. Nenhuma ROM ou save pessoal entra no teste.

A próxima etapa é conectar esse fluxo ao convite em uma sala de teste, persistindo a autorização antes de despachar a partida. A prova acima não habilita as trocas nas salas que já estão em uso.

### Convite da sala e recuperação da autorização

A sala de teste usa o WebSocket de mapa e o mesmo gerenciador de convites. O adaptador de troca só existe quando injetado explicitamente pelo teste; o servidor do jogo normal não fornece esse adaptador. O WebSocket confirma que os participantes foram autenticados e que o terceiro jogador não recebe a proposta nem dados internos. A UI anuncia **Autorização registrada**, não **Troca concluída**, após os dois confirmarem e a fila SQLite aceitar a tarefa.

A fila guarda a proposta autorizada sem guardar os arquivos de save. Um processo que reassume a tarefa só pode encerrar a autorização com sua própria reserva ainda válida. Se os saves já foram gravados mas a resposta se perdeu, o novo processo consulta o recibo atômico pelo identificador e pela proposta exata, sem repetir a troca no emulador. Os testes de fila derrubam subprocessos e reabrem o banco; o roteiro nativo reabre a fila antes de despachar, executa o Cable Club em saves fictícios e valida os dois times após continuar o jogo.

Ainda fora das salas normais: integração do worker inteiramente pela rede, armazenamento dos saves canônicos, retomada do convite antes da segunda confirmação, revisão dos efeitos nativos fora da equipe, testes em dois navegadores e autorização para ligar o recurso aos saves atuais.

### Troca com captura real, recusa e desconexão

Use apenas saves descartáveis. Execute os testes com o emulador de link preparado, a ROM local fixada e uma cópia local de QA com um Pokémon capturado no jogo. Não inclua esses arquivos no Git.

- Configure `POKECOOP_LINK_ASSETS`, `POKECOOP_FIRERED_ROM` e `POKECOOP_WILD_CAPTURE_FIXTURE` para os arquivos locais de teste.
- Rode `node --test --test-concurrency=1 lab/trade-captured-reconnect.test.mjs lab/trade-controller-seats.test.mjs`.

O primeiro teste recria o Cable Club após uma recusa e valida a troca opt-in, o recibo idempotente, a conservação da equipe e as posições originais depois de continuar. O segundo isola os dois controles de um convite: uma desconexão encerra a tentativa e invalida ambos. O módulo não abre conexões, não grava saves e não é chamado pelas rotas normais. Ainda faltam o transporte autenticado ligado à sessão nativa e a integração transacional com o armazenamento de campanha.
