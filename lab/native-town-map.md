# Mapa da Cidade em dupla (previa)

Abra o Mapa da Cidade pela Bolsa → Itens-chave. O cursor, a leitura de
lugares e a saida nativa continuam iguais. O jogo original decide quando
o item fica disponivel. O mapa de Voo, mapas de parede e as ilhas Sevii
nao ganham marcadores nesta previa.

Somente participantes ativos com a mesma ROM na mesma sala aparecem.
Kanto usa o centro da secao nativa, nao a coordenada exata dentro de um
predio. O retrato original do jogador local nao muda. Cada parceiro usa o retrato
nativo do treinador ou treinadora do save. Um pequeno selo ciano separa o
parceiro do jogador local, e o selo ambar indica mesma cidade, mas longe
ou em outra area/piso. Na mesma area e no mesmo piso, ate seis passos sao
considerados perto. Sem dado de aparencia valido, um icone neutro substitui
o retrato.

A interface antiga ocupa os primeiros 288 bytes do mailbox e nao muda.
A previa de 316 bytes acrescenta a assinatura MAP1, oito secoes regionais
os dois bits de proximidade e o tipo de retrato informado pelo jogo. O perfil exato e gerado com a ROM local e
o ELF correspondente:

    node lab/native-profile-tool.mjs <rom.gba> <rom.sym> --town-map

A camada web se limita a manter esses dados em memoria enquanto o mapa
esta aberto. A ROM desenha e remove os marcadores por conta propria. A
alteracao nao concede item, nao grava checkpoints do mapa e nao troca a
ROM padrao.
