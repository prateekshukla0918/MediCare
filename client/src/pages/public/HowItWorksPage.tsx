import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

export function HowItWorksPage() {
  return (
    <article className="section-container information-page">
      <header><h1>How MediConnect Works</h1><p>Schedule a virtual visit, join from your browser and find follow-up information in your workspace.</p></header>
      <ol className="information-list visit-steps">
        <li><h2>Find a doctor</h2><p>Search by name or specialty. Review the doctor’s qualifications, visit fee and available times.</p></li>
        <li><h2>Reserve your appointment</h2><p>Sign in as a patient, select a time and confirm. Manage the appointment from your workspace.</p></li>
        <li><h2>Join your consultation</h2><p>Open the appointment, join the video room and allow your browser to use your microphone and camera. Chat is available in the room.</p></li>
        <li><h2>Review your follow-up care</h2><p>Open your workspace to see any prescriptions or follow-up instructions your doctor adds after the visit.</p></li>
      </ol>
      <Link to="/doctors" className="btn btn-primary">Find a doctor <ArrowRight size={17} aria-hidden /></Link>
    </article>
  );
}
