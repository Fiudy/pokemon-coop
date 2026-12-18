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
