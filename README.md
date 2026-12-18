# PokéCoop

Execute `docker compose up --build -d` e abra http://localhost:8080.

## Sala fixa para jogar em LAN

Configure uma vez no arquivo local `.env`: `POKECOOP_DEFAULT_ROOM=` seguido do código de 16 caracteres da sala atual (o valor que aparece depois de `sala=` no link anterior). Use o código existente para preservar as campanhas; a configuração não move nem apaga saves. Para um servidor novo, pode usar um código novo com 16 dígitos hexadecimais. Depois de iniciar o Compose com essa configuração, abrir o endereço sem `?sala=` leva automaticamente à sala fixa. Na primeira visita, o jogador só precisa informar seu nome e entrar; a ROM Coop homologada carrega automaticamente na sala fixa. Para escolher o tamanho da janela antes de carregar a ROM, abra `/?inicio=manual`. Selecione um arquivo manualmente só ao escolher essa opção. As próximas visitas reaproveitam sua identidade no mesmo perfil **e no mesmo endereço**: alternar entre `localhost` e o IP da rede no mesmo PC separa os dados locais do navegador.

O convidado abre `http://IP-DO-HOST:8080/` do próprio computador; `localhost` só aponta para quem hospeda. Para gerenciar outra sala, use `/?lobby=1` ou abra diretamente um link de sala específico. Estar no lobby não basta para ver o avatar: iniciem a ROM Coop e estejam no mesmo mapa.

## Jogar em uma sala

1. Informe seu nome e clique em **Criar sala**. Compartilhe o convite com os amigos.
2. Cada jogador abre o convite e informa seu nome. Use **Jogar na sala** ou **Janela compacta** para baixar e iniciar a ROM da sala. Use **Trocar ROM** para carregar outro arquivo manualmente.
3. Salve pelo menu do jogo. A sala envia alterações periodicamente e permite envio manual em **Enviar save à sala**.
4. Para retomar, abra a mesma sala no mesmo perfil do navegador e carregue a mesma ROM. A identidade do jogador é guardada no navegador e os saves ficam no volume Docker `room-data`.

Na mesma rede local, abra http://IP-DO-HOST:8080 nos dois computadores e gere o convite a partir desse endereço. A porta TCP 8080 precisa estar acessível no firewall do host. Para acesso fora da rede local, use um endereço HTTPS acessível aos jogadores. O Docker publica localmente na porta 8080. O carregador usa o EmulatorJS 4.2.3 e o núcleo mGBA pelo CDN.

As salas têm lista de presença e saves individuais por ROM. A seção abaixo descreve a presença no mapa para a build Speedchoice. Para a ROM Speedchoice, o ZIP fornece os fontes e o INSTALL.md descreve a compilação separada.

## Presença no mapa do Speedchoice

O navegador lê a memória EWRAM e IWRAM do snapshot do mGBA e envia o estado de posição pelo WebSocket autenticado. As marcações de jogadores aparecem sobre o mapa no mesmo grupo e número de mapa. Pokémon, inventário e eventos ficam no save de cada jogador. O backend só encaminha estado entre jogadores com a mesma ROM.

A sobreposição HTML da ROM anterior usa a build Speedchoice com SHA-256 `3d0c79f1627022e18765766f6cb5ea067f6b5bf7dca115552189ad65a5c3a8ac`. Os endereços em map.js vieram da tabela de símbolos desse ELF. Builds diferentes continuam disponíveis para jogar e salvar. A ROM padrão com sprites nativos está descrita na próxima seção.

Para reproduzir a build do ZIP fornecido, use o Dockerfile separado. Monte o ZIP em /input.zip e um diretório de saída vazio em /output. Exemplo em PowerShell:

    docker build -f Dockerfile.speedchoice -t pokecoop-speedchoice .
    docker run --rm --mount "type=bind,source=C:/caminho/Speedchoice.zip,target=/input.zip,readonly" --mount "type=bind,source=C:/caminho/saida,target=/output" pokecoop-speedchoice

## Sprites nativos

O Docker monta `roms/` como somente leitura e entrega `pokefirered-speedchoice-coop.gba` via `GET /api/rom/default?room=...` para membros autenticados. O servidor valida o SHA-256 antes de aceitar a ROM e retorna um ETag. O navegador verifica o mesmo hash e prepara o save do jogador antes de iniciar o núcleo. O diretório da ROM fica fora do Git e da imagem Docker. O navegador identifica a revisão da ROM pelo SHA-256 e usa os símbolos do ELF em `native-profile.js`. A ROM anterior mantém a sobreposição HTML. Cada versão usa o mesmo save individual da sala porque o formato SRAM é compatível.

Para compilar a revisão com sprites, use os mesmos comandos da seção anterior e adicione `-e COOP_NATIVE=1` logo após `docker run --rm`. Copie o arquivo de saída `pokefirered-speedchoice.gba` para `roms/pokefirered-speedchoice-coop.gba` e reinicie o serviço web. Se recompilar com outras fontes ou ferramentas, atualize o perfil com o hash e os símbolos da nova ROM. A build verificada tem SHA-256 `13b2704981da87ea869e08bd6d468d2cd97d1c036b0cc61a248afb76e09b25ad`.

O patch em `speedchoice/coop.c` reserva o mailbox na EWRAM pelo linker. Na build verificada, `gCoopMailbox` está em `0x02031DFC`. O cabeçalho tem magic, sequência, confirmação, contador de frames e assinatura. O leitor usa o contador de frames para localizar a EWRAM viva no heap do mGBA e descarta cópias serializadas. Cada entrada usa as coordenadas internas do ObjectEvent, com a borda de sete tiles. O patch aplica a conversão ao criar o sprite.

O motor cria sprites de campo com `sprite_new` (a representação visual usada para jogadores remotos no Union Room). Esses sprites vão para os últimos slots de sprite disponíveis. Eles ficam fora de `gObjectEvents` e, portanto, fora da colisão, da interação e dos scripts de NPCs. O patch descarta os próprios sprites ao trocar de mapa e usa a confirmação de versão para acompanhar o mailbox. Até oito jogadores remotos podem aparecer em um mapa.

O cliente confirma mudanças de elevação por duas leituras consecutivas no mesmo mapa. Na ROM, mudanças de elevação recriam o sprite com a prioridade OAM e o subpriority nativos. Passos de um tile interpolam por oito frames. Mudanças de mapa, elevação, identidade ou saltos maiores ajustam a posição diretamente. A saída do overworld limpa sprites e o servidor rejeita sequências antigas. Em rede silenciosa, o cliente expira a presença em 3,5 segundos.

## Retomada e Jornada juntos

Ao voltar para a sala, a ROM padrão tenta retomar o último checkpoint compatível no overworld. O jogo grava o .sav pelo menu separadamente. Use **Reiniciar do último Save do Menu** para descartar o checkpoint e voltar ao fluxo de abertura do jogo com a SRAM da sala. Antes de chegar ao primeiro mapa estável, a introdução segue o fluxo normal do jogo.

O painel **Jornada juntos** mostra o time, HP, atividade, insígnias e mapa dos jogadores conectados com a mesma ROM. O feed recente fica em memória por sala. Veja [o diagnóstico](DIAGNOSTICO.md) para o formato, os símbolos e as escolhas de persistência.

## História da sala

No laboratório, **História da sala** permite reservar um inicial por jogador. As reservas são exclusivas no laboratório e no painel e ficam no volume de dados da sala. No jogo, confirme uma Pokébola para solicitar a reserva. O script entrega o Pokémon quando a sala confirma. Se o servidor ficar indisponível, a espera termina depois de 120 quadros e o jogador pode tentar novamente. O painel também registra quando um jogador obtém a Pokédex. Esse registro informa o grupo sem alterar os saves individuais.


O mailbox acrescenta a máscara de iniciais em +0x94, marcos em +0x95, versão em +0x96, reserva do jogador em +0x97, pedido da ROM em +0x98 e relato da Rota 1 em +0x99. Os marcos mudam avisos e diálogos. Cada jogador ainda recebe a própria Pokédex pelo roteiro local, e a cena guiada da Rota 1 continua executando os passos que preparam o laboratório.

## Interação no mapa

Fique de frente para outro jogador no mesmo mapa e pressione **A**. Escolha **Friendly duel** no menu da ROM. O outro jogador aceita ou recusa na tela do FireRed. Não há painel de convites, modal de troca ou aba nova para responder.

No amistoso 1v1, os dois usam as equipes do último save pelo menu do FireRed já sincronizado com a sala. A batalha usa a mesma área do jogo. **A/B** fecha o resultado e **Esc** permite sair da arena. A campanha volta à posição anterior, sem aplicar alterações de HP, itens, experiência ou outros dados do combate à aventura.

Para habilitar o amistoso em Docker, coloque a build local do núcleo mGBA linkado (os arquivos `mgba-splitscreen-web.js` e `mgba-splitscreen-web.wasm` do laboratório) em `roms/link-spike-assets/`. Após validar os dois arquivos e a ROM Coop homologada, defina no `.env` local:

    POKECOOP_CAMPAIGN_DUEL=1
    POKECOOP_DUEL_ASSETS=/roms/link-spike-assets

Não commite os artefatos. Sem essa configuração, o amistoso fica indisponível. A opção de troca da ROM ainda não executa a transferência na campanha e não abre um modal substituto no site. O convite de dupla contra NPC pode ser aceito no jogo, mas ainda não inicia um combate 2v2.

A colisão usa os tiles e a elevação do mapa. Portas, warps e movimentos forçados seguem as regras originais para manter as passagens acessíveis. A posição remota chega pela rede e movimentos simultâneos podem se sobrepor brevemente com latência.



A treinadora Janice, na Rota 3, tem um seletor experimental ao falar com ela. **Solo 1-on-1** segue o roteiro original e usa o progresso individual. **Invite for 2-on-2** procura um parceiro livre próximo e envia um convite identificado com a treinadora. O aceite ainda não inicia um combate 2v2. A abordagem automática da treinadora mantém o roteiro original.
