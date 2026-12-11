# PiChess

Uma interface local e simples para jogar xadrez contra motores UCI ou acompanhar
partidas entre motores. Também permite dois jogadores humanos no mesmo computador.
Interface em português, com peças SVG, movimentos por clique ou arraste, indicação
de movimentos legais, seleção de promoção, histórico navegável, rotação do tabuleiro,
pausa, desfazer, desistência e exportação PGN.

## Jogar contra o Rizoma e o Conexo

O PiChess foi feito junto com dois motores de código aberto do mesmo autor: o
[Rizoma](https://github.com/loesantos/Rizoma), um motor de pesquisa com uma rede neural
inspirada no método de lattice Boltzmann, e o [Conexo](https://github.com/loesantos/Conexo),
um motor de competição. Para jogar contra eles, clone os três repositórios lado a lado
(o PiChess procura os motores nas pastas vizinhas):

```bash
mkdir xadrez && cd xadrez
git clone https://github.com/loesantos/PiChess.git
git clone https://github.com/loesantos/Rizoma.git
git clone https://github.com/loesantos/Conexo.git
(cd Rizoma && g++ -std=c++17 -O3 -march=native -pthread src/*.cpp -o rizoma)
(cd Conexo && make -j4)
python3 PiChess/pichess.py
```

Os dois motores são compilados uma vez (comandos acima) e precisam de g++ com C++17. Na janela
**Nova partida**, eles aparecem na lista de motores, ao lado do Stockfish, se estiver instalado.

## Executar

```bash
python3 pichess.py
```

O navegador abre em **http://127.0.0.1:8765**. O jogo e os motores rodam no próprio
computador. Não é necessário compilar, instalar pacotes Python ou manter o PyChess
original instalado. Requer Python 3.10 ou superior e um navegador moderno.

Também pode usar `bash iniciar.sh`. Para encerrar o servidor e seus motores,
pressione **Ctrl+C no terminal**. Fechar a aba não encerra a partida; reabra o endereço
para continuar. A partida fica em memória; para guardá-la antes de encerrar, use
**Salvar PGN**. Cada servidor mantém uma única partida compartilhada por suas abas.

Se a porta estiver ocupada:

```bash
python3 pichess.py --port 8766
```

Para iniciar sem abrir uma aba: `python3 pichess.py --no-browser`.

## Motores

No Linux Mint, para instalar o Stockfish:

```bash
sudo apt install stockfish
```

O programa detecta o Stockfish no PATH e em `/usr/games/stockfish`, o Rizoma em
`../Rizoma/rizoma` e o Conexo em `../Conexo/iniciar_conexo.sh` (ou `../Conexo/conexo`). Na janela
**Nova partida**, escolha **Ser humano** ou **Motor UCI** para cada lado. É possível
usar duas instâncias do mesmo motor, inclusive com níveis diferentes, ou executáveis
distintos. Cada lado tem seu processo independente, com 1 thread e 64 MB de hash
quando essas opções são suportadas. O nível de 0 a 20 só se aplica a motores que
oferecem a opção UCI `Skill Level` (como o Stockfish).

Para outro motor, informe o **caminho do executável**, sem argumentos nem aspas.
Ele deve oferecer o protocolo UCI, ter permissão de execução e estar pronto para
rodar. Motores que exigem pesos de rede ou opções adicionais devem ser configurados
antes; pode-se apontar para um script executável que chama o motor com esses argumentos.
Não há suporte CECP/XBoard nesta versão.

O tempo configurado é o **tempo de reflexão por lance**, não um relógio de competição.
Pausar interrompe o cálculo em curso; continuar reinicia o cálculo da mesma posição.
Desfazer sempre pausa a partida. Em humano–motor, desfaz o par de lances quando
isso devolve a vez ao humano; nos demais casos, desfaz um lance.

## Regras e controles

- Xadrez clássico: roque, en passant, quatro opções de promoção, xeque e mate.
- Rever o histórico: os botões ⏮ ◀ ▶ ⏭ embaixo da lista de lances (como no Lichess), os de baixo
  do tabuleiro, ou as teclas ←/→ (Home/↑ vai ao início, End/↓ ao último lance). Clique em
  **Ao vivo** para voltar à posição atual.
- Tecla F: inverter o tabuleiro. Escape: cancelar seleção.
- Empate automático por afogamento, material insuficiente, cinco repetições ou
  75 lances sem captura/movimento de peão. A posição com três repetições ou 50 lances
  permite clicar em **Reivindicar empate**; esta versão não implementa a reivindicação
  antecipada baseada no próximo movimento anunciado.
- Salvar PGN exporta a partida com notação algébrica internacional.
- A avaliação do motor é sempre convertida para o ponto de vista das brancas;
  valores positivos favorecem as brancas. É a última análise do motor que jogou, ou a
  da análise contínua quando ela está ligada.

## Aparência

- **A− / A+** (ou as teclas **−** e **+**): diminuem ou aumentam todo o texto da interface.
- **Aparência**: escolhe o conjunto de peças (Merida, Celta, Fantasia, Clássico ou o Original),
  as cores do tabuleiro (verde, madeira, azul ou cinza), o tamanho do texto, a velocidade com
  que as peças deslizam (suave, rápido ou sem animação) e se a barra de avaliação aparece ao lado
  do tabuleiro, além do **som das peças**: volume (desligado — o padrão —, baixo, normal ou alto) e
  tipo de som (Madeira, Mármore, Vidro, Retrô de 8 bits ou Discreto; clicar num tipo toca uma
  prévia). O botão do alto-falante, na barra superior, liga e desliga o som rapidamente. As escolhas
  ficam guardadas no navegador.
- O som é sintetizado no próprio navegador (sem arquivos de áudio). Há um som para o lance, outro
  para a captura e o roque, um aviso curto no xeque e na promoção e um acorde no fim da partida.
  Avançar ou voltar um lance pelo histórico também toca o som daquele lance.
- As peças deslizam de casa em casa nos lances, no roque, ao navegar pelo histórico e ao inverter
  o tabuleiro; ao arrastar, a peça acompanha o ponteiro. Ao lado de cada jogador aparecem as peças
  que ele capturou e a vantagem de material.

Créditos das peças (os arquivos de licença estão em `static/pieces/*/LICENSE.txt`):
Merida, de Armando Hernandez Marroquin, e Clássico, de Colin M. L. Burnett (GPL 2 ou posterior);
Celta e Fantasia, de Maurizio Monge (MIT); todas obtidas do projeto Lichess.

## Estudo: posições e análise

- **Montar posição** (barra superior) abre um editor: escolha uma peça na paleta e clique nas
  casas (clicar de novo remove), arraste peças para movê-las ou para fora do tabuleiro para
  retirá-las; o botão direito apaga. Defina a vez de jogar e os roques ainda permitidos. A FEN
  aparece embaixo e pode ser colada ou editada diretamente; a posição é verificada (um rei de cada
  cor, nada de peões na primeira ou na última fileira, o lado sem a vez não pode estar em xeque).
- **Analisar esta posição** abre a posição numa partida humano × humano com a análise ligada:
  você move as peças dos dois lados e o motor avalia cada posição.
- **Jogar a partir daqui…** abre a janela de nova partida com a posição já escolhida. Nessa janela,
  em **Posição inicial**, também dá para começar da posição que está no tabuleiro (inclusive uma
  posição antiga que você está revendo) ou colar uma FEN. O PGN salvo leva a FEN inicial.
- **Analisar** (interruptor no painel do motor, ou a tecla **A**) liga a análise contínua da
  posição mostrada no tabuleiro, em qualquer partida: ao vivo ou revendo lances com ← →. Escolha o
  motor e o número de variantes; cada variante mostra a avaliação e os lances em notação algébrica,
  e uma seta indica o melhor lance. Quando é a sua vez, clicar numa variante joga o primeiro lance
  dela. O Stockfish e o Rizoma mostram várias variantes; motores sem a opção MultiPV mostram só a melhor.
- A análise usa um processo separado do motor, com força máxima, e pausa sozinha se a página
  ficar 20 segundos sem atualizar.

## Organização

- `pichess.py`: servidor HTTP local e inicialização.
- `rules.py`: adaptação do núcleo de regras do PyChess e verificação de FEN.
- `uci.py`: comunicação com executáveis UCI, limites e encerramento de processos.
- `match.py`: partida, controles, motores em segundo plano e análise contínua.
- `static/`: interface HTML/CSS/JavaScript e peças.
- `vendor/pychess/`: código original necessário ao núcleo de regras.
- `tests/`: validação de regras, integração UCI, concorrência e API local.

O servidor escuta apenas em `127.0.0.1`, valida o Host e exige token local para
alterar partidas. Os motores são iniciados diretamente, sem executar comandos de shell.

## Testes

```bash
python3 -m unittest discover -s tests -v
```

Os testes UCI usam o Stockfish se estiver instalado; os demais não precisam de motor.

## Créditos e licença

Código PiChess e núcleo PyChess: **GPL-3.0-or-later**; veja `LICENSE`.
O núcleo foi copiado, sem alterações, do checkout PyChess disponibilizado pelo usuário
em 28/11/2026. A árvore `vendor/pychess/Variants` acompanha as dependências do gerador
de movimentos; a interface PiChess oferece apenas xadrez clássico.

Autores do PyChess: veja `vendor/PYCHESS_AUTHORS` e https://github.com/pychess/pychess.
Peças Kosal: **Kosal Sen / Philatype**, obtidas do conjunto `pieces/kosal` do PyChess,
sob **CC BY 4.0**; veja `static/pieces/LICENSE.txt`, https://www.philatype.com e
https://creativecommons.org/licenses/by/4.0/.
