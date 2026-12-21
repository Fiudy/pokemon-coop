# Interface nativa e lançamento por etapas

A tecla A diante de outro jogador abre o menu do FireRed. O site faz a sala,
o transporte e a persistência; não deve pedir um segundo aceite. A ROM mostra
o nome do parceiro, confirma ações e distingue pedido enviado, recusa,
expiração e indisponibilidade. A troca deve aparecer claramente indisponível
até o fluxo de seleção, confirmação e transferência efetiva estar homologado.

## Compatibilidade de ROM e saves

- A ROM anterior é identificada pelo hash imutável. Seu mailbox de 164 bytes
  não recebe os campos novos. O perfil da prévia, com 288 bytes, usa os mesmos
  primeiros 164 bytes e um marcador próprio antes de nomes e avisos.
- O binário e a tabela do linker ficam fora do Git. Gere os endereços a partir
  do mesmo build com `node lab/native-profile-tool.mjs arquivo.gba arquivo.sym --ux-v1`.
  Só registre hashes de versões compiladas e verificadas.
- O save do menu (.sav) pertence a cada jogador e reaproveita a chave estável
  da campanha. Checkpoints de emulador ficam separados por hash da ROM: não
  converta snapshots antigos ou tente carregar RAM de outra revisão.
- A troca de revisão só acontece após validar, em sala descartável, que dois
  saves reais do menu abrem na ROM nova sem mudar equipe, insígnias ou mapa.
  Manter uma cópia da ROM antiga permite voltar à revisão anterior.
- A arena do amistoso reproduz a sequência do FireRed original com a ROM já
  homologada e cópias dos times. Não use a revisão de prévia nessa arena sem
  validar boot, dano, resultado e retorno aos dois mapas da campanha.

## Aceite da prévia

1. Aproxime os avatares na mesma sala e confirme que o nome certo aparece.
2. Envie, recuse e deixe expirar convites de amistoso no jogo. A interface
   somente informa envio após resposta do servidor.
3. Aceite e termine uma luta; ambos retornam ao mesmo mapa/posição com saves
   intactos. Repita com desconexão e cancelamento.
4. Abra a opção de troca antes da liberação: o jogo explica a indisponibilidade
   e não cria oferta nem abre modal no site.
5. Para liberar troca, exigir duas escolhas de slot, dois aceites no jogo, duas
   saídas nativas validadas e gravação transacional. Recusa ou queda não pode
   gravar só um lado. Reabrir os dois saves confirma as equipes e os mapas.

Depois da troca, o próximo marco de campanha é um 2v2 completo em Janice,
preservando o solo e atribuindo o resultado apenas a quem cumpriu o encontro.

## Critérios para o coop completo

1. A identidade da dupla permanece separada das atividades. Os parceiros podem iniciar uma atividade sem dissolver a dupla. Validar em dois dispositivos na mesma rede, incluindo retorno à mesma vaga após uma queda.
2. A troca pode ser iniciada ao encontrar outro jogador disponível no mapa, a qualquer ponto da campanha em que ambos tenham um Pokémon apto para oferecer. Convite, aceite, escolha, confirmações, cancelamento e resultado acontecem no jogo. Validar saída para o mapa, retomada após queda e gravação atômica dos dois saves autenticados. O fluxo web de laboratório continua restrito aos testes.
3. O inicial é escolhido na Pokébola e usa a confirmação da sala. Cobrir escolhas simultâneas, reconexão, retomada após reserva e após entrega. Validar a entrega no jogo e definir o tratamento de reservas abandonadas e salas com mais de três identidades.
4. Validar a Janice com dois controles e crédito persistente por jogador. Depois expandir os encontros e a cobertura de itens e recompensas dos próximos capítulos.
5. Homologar Wi-Fi entre dois dispositivos. Para emuladores externos, validar primeiro o transporte do link do GBA em um emulador escolhido e a retomada de sessão. Medir a necessidade de Bluetooth depois dessa prova.

O patch de ROM já contém a opção **Trocar** e o diálogo nativo de aceite ou recusa. A sala padrão responde com indisponibilidade até existir uma sessão nativa integrada aos saves da campanha. Para homologar o patch, compile a ROM, registre o perfil do mesmo ELF e exercite o fluxo com dois consoles emulados antes de promover a revisão.

No laboratório, a sessão agora pode abrir o Cable Club com cópias dos times de dois saves de campanha. A verificação compara as equipes copiadas com as originais antes de aplicar o resultado. A gravação experimental preserva o treinador e a posição de cada save original. O Cable Club desta ROM exige pelo menos dois Pokémon em cada equipe.

O patch também oferece **Formar dupla**, **Conferir times** e **Sair da dupla** ao pressionar A diante do parceiro. O servidor verifica a proximidade no convite e no aceite e confirma a identidade do parceiro nas ações da dupla. Cada jogador usa **Conferir times** para enviar a revisão do próprio save. O resultado aparece no jogo. Os controles da sala continuam disponíveis para ROMs anteriores e para quem está fora do mapa do parceiro.
