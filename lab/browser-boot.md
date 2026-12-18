# Diagnóstico do boot no navegador

Teste manual em Chrome, em cópia descartável do PokéCoop no loopback. Nenhuma aba ou sala de uso real foi alterada. A cópia acrescentou um contador de `requestAnimationFrame` visível ao DOM e permitiu desligar `startMap` somente para diagnóstico.

| Condição | Observação |
| --- | --- |
| Sala de teste com mapa ativo | O emulador anunciou “Em jogo na sala” e conectou a presença. A página reportou `visible`, foco ativo e cerca de 1 callback de animação por segundo em amostras consecutivas. |
| Mesma sala sem iniciar `startMap` | A cadência também caiu a cerca de 1 callback por segundo. O canvas passou de preto a um quadro branco da abertura após a tecla Start, mas não chegou ao Continue durante a janela observada. |
| Página inicial sem emulador | A cadência também foi baixa na mesma superfície: amostra de 4 callbacks por segundo após carregar o DOM. |
| Ensaio anterior com save sintético | Chrome exibiu “Save individual restaurado da sala” e reconectou a identidade na sala; o FireRed chegou à tela de copyright. Isso não comprova retomada da posição pelo navegador. |

O diagnóstico **não** aponta uma correção de frontend confirmada. A lentidão persistiu sem o loop do mapa e mesmo quando a própria página indicava visibilidade e foco. A documentação do [Chrome sobre agendamento de quadros](https://developer.chrome.com/blog/background_tabs) ajuda a explicar testes em aba de fundo, mas não explica por si só a amostra em primeiro plano. Não desabilitar `startMap` no aplicativo como solução para esse teste.

## Aceite visual restante

1. Abrir o ambiente descartável em uma janela realmente ativa e confirmar que a abertura progride no ritmo esperado.
2. Usar Start → Continue, mover o personagem até um ponto inequívoco, abrir o menu do FireRed e salvar.
3. Usar “Sincronizar save do jogo”, esperar a confirmação da sala, fechar a aba e abrir o mesmo convite no mesmo perfil.
4. Confirmar a identidade e o mesmo mapa/quadrado; diferenciar continuação pelo save do menu de retomada automática pelo checkpoint. Se a abertura estiver lenta também numa janela normal, comparar a mesma ROM e CDN sem sala antes de atribuir a falha ao PokéCoop.
