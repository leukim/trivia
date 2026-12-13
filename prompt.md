I want you to create a trivial session manager app. It will be used to manage live hosted trivia or pub quiz sessions.

Features:
* Admin UI behind simple password login:
  * CRUD sessions
  * Configure session options
    * question timer on/off and the time
    * display participant points on their UI
    * display participant points between questions
  * Display participant join QR
  * End session
  * See/display results and statistics
  * During the session:
    * start a new question which lets the participants buzz in
    * mark a question as
      * correct and award points to the participant
      * incorrect and allow someone else to buzz in
      * skip if no one buzzed in
* Participants can scan a QR code with their phones and get take to a web to join the session.
* Participant UI after joining:
  * Big button to buzz in to reply
  * (if configured) show the points they have
  * Once the session has ended, show results