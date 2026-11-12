import packageJson from  '../../package.json'

import React from 'react';
import { withTranslation } from 'react-i18next';

import * as  js_siteConfig from '../js/config/js_siteConfig.js';

class ClssFooterControl extends React.Component {
	constructor()
	{
        super ();
		this.state = {};
    }

    componentDidMount()
    {
        this.m_flag_mounted = true;
        fetch('/version.json').then((res) => {
            if (!res.ok) return null;
            return res.json();
        }).then((stamp) => {
            if (this.m_flag_mounted && stamp) this.setState({ stamp });
        }).catch(() => {});
    }

    componentWillUnmount()
    {
        this.m_flag_mounted = false;
    }

    render()
    {
        const year = (new Date()).getFullYear();
        const stamp = this.state.stamp;
        const build_label = stamp
            ? `build:${stamp.build_number} ${stamp.short_sha}${stamp.dirty ? ' dirty' : ''}`
            : `build:${packageJson.build_number}`;

        return (
            <footer className="text-center bg-4 text-light">

                <p className="user-select-none">© Copyright  2014-{year}, <a href={js_siteConfig.CONST_HOME_URL} className="a_nounderline a_hoverinvers link-success" data-bs-toggle="tooltip" title="DroneEngage">{js_siteConfig.CONST_TITLE}</a> <span className="small text-decoration-underline">  {build_label}</span></p>

            </footer>
        );
    }
}

export default withTranslation()(ClssFooterControl);
