import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

export function AboutPage() {
  return (
    <article className="section-container information-page">
      <header>
        <h1>About MediConnect</h1>
        <p>MediConnect brings appointment booking, video visits and follow-up records into one place for patients and their care teams.</p>
      </header>
      <dl className="information-list">
        <div><dt>Doctor verification</dt><dd>Administrators review the profile and credentials submitted by a doctor before making that profile available for booking.</dd></div>
        <div><dt>Medical records</dt><dd>Patients can choose whether eligible doctors can see their uploaded documents. Access is checked again when a document is downloaded.</dd></div>
        <div><dt>Consultation recording</dt><dd>When transcription is configured, audio capture requires consent from both participants. Only the treating doctor can sign a generated clinical note.</dd></div>
      </dl>
      <Link to="/doctors" className="btn btn-primary">Browse doctors <ArrowRight size={17} aria-hidden /></Link>
    </article>
  );
}
