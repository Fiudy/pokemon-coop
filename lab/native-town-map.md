# Mapa da Cidade em dupla (previa)

Abra o Mapa da Cidade pela Bolsa → Itens-chave. O cursor, a leitura de
lugares e a saida nativa continuam iguais. O jogo original decide quando
o item fica disponivel. O mapa de Voo, mapas de parede e as ilhas Sevii
nao ganham marcadores nesta previa.

Somente participantes ativos com a mesma ROM na mesma sala aparecem.
Kanto usa o centro da secao nativa, nao a coordenada exata dentro de um
predio. O vermelho do jogador local continua nativo. Na mesma cidade, ponto
turquesa indica um parceiro ate seis passos de distancia na mesma area e
piso; anel ambar indica um parceiro mais longe ou numa area/piso diferente.
Dois sinais podem aparecer lado a lado para parceiros distintos.

A interface antiga ocupa os primeiros 288 bytes do mailbox e nao muda.
A previa de 304 bytes acrescenta a assinatura MAP1, oito secoes regionais
e os dois bits de proximidade. O perfil exato e gerado com a ROM local e
o ELF correspondente:

    node lab/native-profile-tool.mjs <rom.gba> <rom.sym> --town-map

A camada web se limita a manter esses dados em memoria enquanto o mapa
esta aberto. A ROM desenha e remove os marcadores por conta propria. A
alteracao nao concede item, nao grava checkpoints do mapa e nao troca a
ROM padrao.
