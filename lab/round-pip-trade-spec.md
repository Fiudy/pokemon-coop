# PokéCoop: execução da troca e janela PiP

## Meta e controles de escopo

1. Em uma sala isolada, duas pessoas aprovam a mesma oferta. O servidor registra a autorização, um worker executa o Cable Club com saves fictícios e o resultado aparece somente à dupla. Se o processo cair antes do despacho, a mesma autorização deve ser recuperada. Se cair depois de gravar os dois saves, o recibo deve ser recuperado sem outra troca.
2. No jogo principal (EmulatorJS), o botão **Janela flutuante** abre um espelho nativo da imagem nos navegadores que suportam PiP de vídeo e captura de canvas. O jogador continua controlando pela aba original; a janela não duplica som nem executa outro emulador. Não há gravação, compartilhamento de tela ou tráfego externo para criar o PiP.
3. Somente modo de laboratório para execução da troca. A configuração padrão das salas continua sem o novo executor. Não ligar saves reais, não publicar e não alterar a 8080. PiP só abre após um clique, e navegador sem suporte continua jogável.

## Frente de trabalho dos 20 agentes

| # | Papel e tarefa | Critério de aceite |
|---|---|---|
| 1 | Coordenação: manter fila, dependências e evidências; cobrar revisão antes de fechar. | Um resultado ou bloqueio observável por tarefa, sem chamar laboratório de produção. |
| 2 | Pesquisa PiP: conferir captura de canvas e janela nativa nas APIs dos navegadores. | Definir alvo Chrome/Edge desktop e listar limites de iOS, Safari, Firefox e foco sem presumir compatibilidade. |
| 3 | Design do controle: botão visível após inicializar o jogo, mensagem objetiva de suporte. | Usuário distingue abrir, fechar, incompatibilidade e erro sem perder o jogo. |
| 4 | Frontend PiP: controlar stream, vídeo e ciclo de abertura/fechamento. | Clique explícito, uma única janela, imagem espelhada; tracks liberadas no erro e ao fechar. |
| 5 | Integração EmulatorJS: usar o canvas original, ligar ao início do jogo e troca da ROM. | Abrir/fechar não reinicia o emulador, não move o canvas e não altera save. |
| 6 | Acessibilidade: teclado, foco, texto alternativo de estado. | Botão operável sem mouse e status anunciado; explicar controles apenas na aba principal. |
| 7 | Compatibilidade: bloqueio da API, canvas indisponível e política do navegador. | Falha clara e aba continua jogável; sem permissão artificial, sem popup automático. |
| 8 | Desempenho: observar cadência/autoplay e liberação de recursos. | Sem captura inativa e sem segundo áudio; perfis em segundo plano não são prometidos como equivalentes. |
| 9 | QA PiP: abrir, alternar de janela, fechar pelo controle nativo e reabrir. | Confirmar janela real quando possível; registrar claramente o que foi simulado. |
| 10 | Frontend da troca: diferenciar autorização, processamento, troca concluída e falha. | “Concluída” só depois do recibo que comprova os dois saves. |
| 11 | Salas/WebSocket: vincular pedido aos dois membros autenticados. | Terceiro jogador ou outra sala não recebe oferta nem status; reenvio não cria novo trabalho. |
| 12 | Identidade/revisão: ligar participantes, ROM, slots e fingerprints aos saves canônicos. | Proposta antiga expira após mudança; lista mostrada vem da seleção que foi confirmada. |
| 13 | Fila/backend: reivindicar e renovar reserva; tratar perda de reserva e falha terminal. | Reinício recupera pendência, worker vencido não confirma conclusão, terminal não roda novamente. |
| 14 | Worker FireRed: executar ROM pinada com buffers descartáveis fora do event loop da sala. | Cable Club usa entradas nativas, retorna dois exports válidos, não lê save real nem altera ROM. |
| 15 | Executor da troca: checar recibo, executar apenas se necessário e registrar resultado. | Cair depois do commit não repete a troca; recusa proposta ou revisão incompatível. |
| 16 | Persistência: validar ambos os times e comparar revisões antes do commit. | Ambos novos ou ambos antigos; perda de execução não duplica Pokémon. |
| 17 | Status privado/reconexão: projetar estado da fila só para os participantes. | Só retorna estado público, nunca token, chave do save, hash ou bytes. |
| 18 | QA de falhas: queda antes do despacho e após commit, expirados, reconexão e conflitos. | Provas determinísticas de recuperação e pelo menos um teste com dois saves reabertos. |
| 19 | QA integrada/Saves/LAN: convite → execução → recibo → continuar nos dois saves, depois dois PCs. | Os dois times trocados reabrem, progresso restante intacto; duas máquinas físicas têm aceite separado. |
| 20 | Revisão de release: testes, Docker, escopo, desativação e plano de volta. | Suite verde, padrão desligado para a troca, sem artefatos privados, sem publicar nesta rodada. |

## Ordem e responsabilidades da rodada

A trilha PiP (2–9) e a trilha de troca (10–18) podem evoluir em paralelo. 19 e 20 vêm depois de cada integração ter um artefato revisável. A equipe pode acumular papéis por onda; esta tabela é a especificação de responsabilidades e não afirma que as 20 entregas foram concluídas.

### Referências primárias

- [Chrome: janela Picture-in-Picture de documento e diferença para PiP de vídeo](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)
- [API de captura de mídia de elementos – W3C](https://w3c.github.io/mediacapture-fromelement/)
- [Especificação Picture-in-Picture – W3C](https://w3c.github.io/picture-in-picture/)
- [EmulatorJS 4.2.3](https://github.com/EmulatorJS/EmulatorJS/releases/tag/v4.2.3)

### Estado desta rodada: janela flutuante e piloto de sala

**PiP no jogo:** no EmulatorJS, abra **Janela flutuante** depois de iniciar a ROM. A aba original continua responsável pelo som e pelos controles. Chrome e Edge em ambiente Chromium de teste abriram e fecharam a janela nativa com um canvas sintético. Os testes de módulo cobrem captura, falhas, fechamento nativo, troca de ROM e liberação da captura. Isso não substitui uma sessão manual com a ROM real e a janela do sistema visível.

**Troca:** a prova de laboratório começa pelo convite WebSocket, persiste o aceite, reabre a fila, roda o Cable Club em um worker isolado, grava os dois saves e reabre os dois times. A consulta pública de estado responde só para a dupla. O worker rejeita arquivos que não correspondam às fixtures sintéticas e não está habilitado no servidor padrão. Ele não é um executor de trocas sobre saves da campanha.
