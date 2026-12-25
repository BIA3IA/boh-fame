# Texts of the two final tests. None of the words and sentences is a command: whatever is recognised in them is false.
CMDS=["avanti","indietro","ripeti"]
TEST2_WORDS="""avanza avanzo avantieri volanti pesanti piccanti croccanti bollenti restanti importanti davanzale indiretto dietrofront vetri ripetente ripetuto ripeteva ripida
ripiani ripostiglio dispensa dispense dispensare dispari dispetto disperata sospesa sorpresa spesa pensa scomparsa risposta
credenza cassetto scaffale barattolo scatola sacchetto vassoio mestolino frusta grattugia imbuto colino mattarello spatola pirofila casseruola
ceci fagioli lenticchie piselli fagiolini cavolfiore broccoli porri asparagi carciofi radicchio finocchio zucca funghi olive capperi
uvetta pinoli mandorle noci nocciole miele marmellata cioccolato cannella vaniglia lievito zafferano origano timo salvia alloro
vitello tacchino coniglio acciughe merluzzo cozze vongole calamari speck pancetta bresaola gorgonzola pecorino mascarpone
lunedì martedì giovedì stamattina adagio piano forte presto tardi niente tutto nulla bravo ecco dai senti scusa
undici quindici venti sessanta cento chilo etto cucchiaino pizzico bicchierino""".split()
TEST2_SENT="""La dispensa è vuota, andiamo avanti con quello che c'è.|Guarda in dispensa se c'è ancora del riso.|In dispensa, davanti, c'è la farina.|Metti la pasta in dispensa, dietro ai pelati.|Ho chiuso la dispensa e sono tornato indietro.|Se apri la dispensa ti ripeto dove sta il sale.
Questa dispensa va avanti così da anni.|Dalla dispensa torna indietro con lo zucchero.|La dispensa dietro la cucina è umida.|Sistemo la dispensa e poi vado avanti io.|Una dispensa piena non si ripete spesso.|Dispensa consigli a tutti, quello lì.
Chi ha lasciato aperta la dispensa?|La dispensa della nonna profumava di mele.|Avanti, svuota la dispensa.|Indietro non si torna, la dispensa è finita.|Ripeti dove hai messo le chiavi della dispensa.|In dispensa mancano i ceci e le lenticchie.
Fai spazio in dispensa, avanti, che pesa.|Dispensa e frigo sono pieni.|Vai in dispensa e portami due uova.|Il professore ha dato la dispensa, ripetiamo domani.|La dispensa sta lì, avanti a sinistra.|Pulire la dispensa mi stanca.
Che spesa, avanti di questo passo finiamo i soldi.|Non si pensa mai a chi resta indietro.|Chi pensa avanti compra due pacchi.|Di spesa indietro non se ne porta.|Lui dispensa sorrisi avanti e indietro.|Senza spesa andiamo avanti fino a giovedì.
Ci pensa Andrea, tu vai avanti.|La risposta, ripeti, è sempre la stessa.|Spingi la sedia un po' più indietro.|Avanti, chi comincia?|Vieni avanti che non si vede niente.|Da oggi in avanti niente zucchero.
Il conto torna indietro di dieci euro.|Ripeti piano, per favore.|Lo ripete ogni volta che viene.|Hanno rimandato indietro il pacco.|I piatti piccanti non fanno per me.|I restanti li mettiamo in freezer.
Fai un passo indietro, è bollente.|Guarda avanti quando porti la zuppa.|L'orologio del forno va avanti di cinque minuti.|Ripeto, il sale va alla fine.|Quanti ne vuoi, due o tre?|Santi numi, che caldo.
Accendi il forno a centottanta gradi.|Trita finemente la salvia.|Lascia i ceci in ammollo tutta la notte.|Sciacqua il riso finché l'acqua è limpida.|Tosta le mandorle in padella senza olio.|Metti la teglia sul ripiano più basso.
Sfuma con mezzo bicchiere di vino bianco.|Copri la ciotola con un panno umido.|La salsa si è addensata troppo.|Aggiungi due cucchiai di acqua calda.|Il pane sta lievitando vicino al termosifone.|Rompi le uova una alla volta.
Elimina la parte verde dei porri.|Pela i pomodori dopo averli sbollentati.|Il coniglio deve marinare almeno tre ore.|Unisci il parmigiano a fuoco spento.|Schiaccia bene le patate con la forchetta.|Condisci l'insalata solo all'ultimo.
Mi serve la casseruola grande.|Dov'è finito il mattarello?|Questo barattolo non si apre.|La lavastoviglie ha appena finito.|C'è da cambiare la bombola del gas.|Il frullatore fa un rumore strano.
Attacca la spina, per cortesia.|Hai visto le presine?|Ho rotto un altro bicchiere.|Prendi lo straccio, è caduta l'acqua.|Si è fulminata la luce della cappa.|Il rubinetto perde di nuovo.
A che ora arrivano gli altri?|Marta porta il dolce.|Siamo in otto, forse in nove.|Serve una sedia in più.|Apri tu, hanno suonato.|Lascia le scarpe all'ingresso.
Vuoi un aperitivo mentre aspetti?|Le olive sono in quella ciotolina.|Brindiamo alla vostra.|Com'è andato il viaggio?|Abbiamo trovato traffico in autostrada.|Raccontami tutto con calma.
Papà ha detto che chiama dopo.|Hai finito i compiti?|Spegni la televisione, si cena.|Non si gioca con il cibo.|Finisci almeno la verdura.|Domani c'è la gita, ricordati il pranzo al sacco.
La settimana scorsa ho mangiato malissimo.|Il medico mi ha tolto il sale.|Io la carne rossa la mangio poco.|Preferisco il pesce alla griglia.|Questo formaggio puzza ma è squisito.|Le cozze chiuse vanno buttate.
Ho comprato un chilo di arance.|Al mercato i carciofi costano meno.|Lo scontrino è dentro la borsa.|Il pescivendolo era già chiuso.|Prendo sempre la stessa marca di caffè.|Mancano solo il burro e le noci.
Fuori sta nevicando.|Metti la giacca se vai in balcone.|Il gatto ha rubato una fetta di prosciutto.|Porta giù l'umido, per piacere.|Domenica dormiamo fino a tardi.|Che film guardiamo stasera?
Secondo me ci manca un po' di limone.|È venuto meglio dell'altra volta.|La crosta è bella croccante.|Sotto si è bruciato, ma il resto è buono.|Tagliane un pezzetto anche per lei.|La ricetta diceva quaranta minuti.
Leggi tu, io ho le mani sporche.|A che punto siamo?|Aspetta che finisco qui.|Fammi vedere quanto ne resta.|Così è troppo liquido, aggiungi farina.|Fatto, e adesso?
Non ti sento, c'è la cappa accesa.|Hai detto trecento o quattrocento?|Un attimo che controllo.|Dimmelo quando bolle.|Tienilo d'occhio un secondo.|Ecco, adesso abbassa.""".replace("\n","|").split("|")
